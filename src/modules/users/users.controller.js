import { db } from '../../db/knex.js';
import { env } from '../../config/env.js';
import { audit } from '../../middleware/audit.js';
import { AppError, badRequest } from '../../utils/AppError.js';
import { createToken } from '../../utils/tokens.js';
import { sendMail } from '../../utils/mailer.js';

const ROLES = ['sponsor', 'field_officer', 'program_manager', 'admin', 'child'];
const STATUSES = ['active', 'pending', 'inactive'];
const ROLE_LABEL = { sponsor: 'Sponsor', field_officer: 'Field Officer', program_manager: 'Program Manager', admin: 'Administrator', child: 'Child' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const dto = (u) => ({
  id: u.id, fullName: u.full_name, email: u.email, phone: u.phone, role: u.role, region: u.region,
  status: u.status, emailVerified: !!u.email_verified_at, mfaEnabled: u.mfa_enabled,
  createdAt: u.created_at, lastLoginAt: u.last_login_at,
});

async function findUser(id) {
  if (!UUID.test(id)) throw new AppError(404, 'User not found');
  const u = await db('users').where({ id }).first();
  if (!u) throw new AppError(404, 'User not found');
  return u;
}

// sign the user out everywhere (connect-pg-simple 'session' table)
const revokeSessions = (id) => db('session').whereRaw("sess->>'userId' = ?", [id]).del().catch(() => {});

const likeEscape = (s) => s.replace(/[\\%_]/g, '\\$&');

export async function list(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  const { role, status } = req.query;
  const search = String(req.query.search ?? '').trim();

  const base = db('users');
  if (ROLES.includes(role)) base.where({ role });
  if (STATUSES.includes(status)) base.where({ status });
  if (search) {
    const like = `%${likeEscape(search)}%`;
    base.where((w) => w.whereILike('full_name', like).orWhereILike('email', like));
  }

  const [{ count }] = await base.clone().count('* as count');
  const rows = await base
    .clone()
    .select('id', 'full_name', 'email', 'phone', 'role', 'region', 'status', 'email_verified_at', 'mfa_enabled', 'created_at', 'last_login_at')
    .orderBy('created_at', 'desc')
    .limit(limit)
    .offset((page - 1) * limit);

  const total = Number(count);
  res.json({ data: rows.map(dto), meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
}

export async function regions(_req, res) {
  const rows = await db('children').whereNotNull('region').distinct('region').orderBy('region');
  res.json({ data: rows.map((r) => r.region) });
}

export async function create(req, res) {
  const b = req.valid.body;
  if (await db('users').where({ email: b.email }).first()) {
    throw new AppError(409, 'A user with this email already exists.');
  }

  let fullName = b.fullName;
  let region = b.region || null;
  let child = null;
  if (b.role === 'child') {
    child = await db('children').where({ id: b.childId }).first();
    if (!child) throw badRequest('Child not found.');
    if (child.user_id) throw new AppError(409, 'This child already has an account.');
    fullName = child.full_name;       // name and region always come from the child record
    region = child.region ?? null;
  }

  let user;
  try {
    user = await db.transaction(async (trx) => {
      const [u] = await trx('users')
        .insert({ full_name: fullName, email: b.email, phone: b.phone || null, role: b.role, region, status: 'pending' })
        .returning('*');
      if (child) await trx('children').where({ id: child.id }).update({ user_id: u.id });
      return u;
    });
  } catch (e) {
    if (e.code === '23505') throw new AppError(409, 'A user with this email already exists.');
    throw e;
  }

  const token = await createToken(user.id, 'invite', 60 * 24 * 7);
  const sent = await sendMail({
    to: user.email,
    subject: 'You have been invited to SponsorTrack',
    text: `Hello ${user.full_name},\n\nAn administrator created a ${ROLE_LABEL[user.role]} account for you. Set your password here: ${env.clientUrl}/verify-email?token=${token}\n\nThis link expires in 7 days.`,
  }).then(() => true, () => false);

  await audit(req, 'USER_CREATED', 'user', user.id);
  res.status(201).json({
    success: true,
    message: sent
      ? `Invite sent to ${user.email}.`
      : 'Account created, but the invite email could not be sent. Use "Resend invite" on the user.',
  });
}

export async function update(req, res) {
  const target = await findUser(req.params.id);
  const p = req.valid.body;
  const roleChange = !!p.role && p.role !== target.role;

  if (target.id === req.user.id && (p.status === 'inactive' || roleChange)) {
    throw badRequest('You cannot deactivate or change the role of your own account.');
  }
  if (target.role === 'child' && p.role) throw badRequest('A child account cannot change role.');
  if (p.status === 'active' && !target.email_verified_at) {
    throw badRequest('This user has not accepted the invite yet. Use "Resend invite" instead.');
  }
  if (roleChange && (await db('sponsorships').where({ sponsor_id: target.id, status: 'active' }).first())) {
    throw badRequest("End this sponsor's active sponsorships before changing their role.");
  }

  const finalRole = p.role ?? target.role;
  const finalRegion = p.region !== undefined ? p.region : target.region;
  if (finalRole === 'field_officer' && !finalRegion) throw badRequest('Region is required for field officers.');

  const upd = { updated_at: db.fn.now() };
  if (p.fullName !== undefined) upd.full_name = p.fullName;
  if (p.phone !== undefined) upd.phone = p.phone;
  if (p.role !== undefined) upd.role = p.role;
  if (p.region !== undefined) upd.region = p.region;
  if (p.status !== undefined) upd.status = p.status;
  await db('users').where({ id: target.id }).update(upd);

  if (p.status === 'inactive' || roleChange) await revokeSessions(target.id);
  await audit(req, 'USER_UPDATED', 'user', target.id);
  res.json({ success: true, message: 'User updated.' });
}

export async function deactivate(req, res) {
  const target = await findUser(req.params.id);
  if (target.id === req.user.id) throw badRequest('You cannot deactivate your own account.');
  await db('users').where({ id: target.id }).update({ status: 'inactive', updated_at: db.fn.now() });
  await revokeSessions(target.id);
  await audit(req, 'USER_DEACTIVATED', 'user', target.id);
  res.json({ success: true, message: `${target.full_name} was deactivated.` });
}

export async function resendInvite(req, res) {
  const target = await findUser(req.params.id);
  if (target.email_verified_at) throw badRequest('This user has already confirmed their email.');
  if (target.status === 'inactive') throw badRequest('Reactivate this account before sending a new link.');

  // invited users have no password yet; self-registered sponsors do
  const invited = !target.password_hash;
  const token = await createToken(target.id, invited ? 'invite' : 'verify_email', invited ? 60 * 24 * 7 : 60 * 24);
  await sendMail({
    to: target.email,
    subject: invited ? 'You have been invited to SponsorTrack' : 'Verify your SponsorTrack account',
    text: `Hello ${target.full_name},\n\n${invited ? 'Set your password' : 'Verify your email'}: ${env.clientUrl}/verify-email?token=${token}`,
  });
  await audit(req, 'USER_INVITE_RESENT', 'user', target.id);
  res.json({ success: true, message: `A new link was sent to ${target.email}.` });
}

// children who do not have a login yet (for the Invite User form)
export async function childrenAvailable(_req, res) {
  const rows = await db('children').whereNull('user_id').orderBy('full_name').select('id', 'code', 'full_name');
  res.json({ data: rows.map((c) => ({ id: c.id, code: c.code, fullName: c.full_name })) });
}

// staff accounts that confirmed their email and wait for approval
export async function listPending(_req, res) {
  const rows = await db('users')
    .where({ status: 'pending' })
    .whereNot({ role: 'sponsor' })
    .whereNotNull('email_verified_at')
    .orderBy('created_at', 'asc')
    .select('id', 'full_name', 'email', 'phone', 'role', 'region', 'created_at');

  res.json({
    data: rows.map((u) => ({
      id: u.id, fullName: u.full_name, email: u.email, phone: u.phone,
      role: u.role, region: u.region, createdAt: u.created_at,
    })),
  });
}

async function loadPending(id) {
  const user = await findUser(id);
  if (user.status !== 'pending' || user.role === 'sponsor') {
    throw badRequest('This account is not waiting for approval.');
  }
  if (!user.email_verified_at) throw badRequest('This user has not verified their email yet.');
  return user;
}

export async function approveUser(req, res) {
  const user = await loadPending(req.params.id);
  await db('users').where({ id: user.id }).update({
    status: 'active',
    region: req.body?.region ?? user.region,
    updated_at: db.fn.now(),
  });
  await audit(req, 'USER_APPROVED', 'user', user.id);
  await sendMail({
    to: user.email,
    subject: 'Your SponsorTrack account was approved',
    text: `Hello ${user.full_name},\n\nYour account has been approved. You can now sign in: ${env.clientUrl}/`,
  }).catch(() => {}); // a mail failure should not undo the approval
  res.json({ success: true, message: `${user.full_name} approved.` });
}

export async function rejectUser(req, res) {
  const user = await loadPending(req.params.id);
  await db('users').where({ id: user.id }).update({ status: 'inactive', updated_at: db.fn.now() });
  await audit(req, 'USER_REJECTED', 'user', user.id);
  await sendMail({
    to: user.email,
    subject: 'Your SponsorTrack account request',
    text: `Hello ${user.full_name},\n\nYour request for staff access was not approved. Contact your administrator for details.`,
  }).catch(() => {});
  res.json({ success: true, message: `${user.full_name} rejected.` });
}