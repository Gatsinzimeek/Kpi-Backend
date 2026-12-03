import { db } from '../../db/knex.js';
import { audit } from '../../middleware/audit.js';
import { AppError, badRequest, forbidden } from '../../utils/AppError.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AppError(404, 'Case not found');
const ALLOWED = {
  child: ['staff'],
  sponsor: ['staff'],
  field_officer: ['child', 'staff'],
  program_manager: ['sponsor', 'child', 'staff'],
};
const OWN_AUDIENCE = { child: 'child', sponsor: 'sponsor' };

// ---------- helpers ----------
const activeUsers = (role) => db('users').where({ role, status: 'active' });
const idsOf = async (q) => (await q.select('id')).map((u) => u.id);

async function notify(userIds, title, body) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length) await db('notifications').insert(ids.map((user_id) => ({ user_id, type: 'message', title, body })));
}

const myChild = (userId) => db('children').where({ user_id: userId }).first();
const activeSponsorship = (childId) => db('sponsorships').where({ child_id: childId, status: 'active' }).first();

// field officers of the child's region; program managers when there is none
async function regionOfficersOrManagers(child) {
  const fo = child.region ? await idsOf(activeUsers('field_officer').where({ region: child.region })) : [];
  return fo.length ? fo : idsOf(activeUsers('program_manager'));
}
const currentHandlers = (c, child) =>
  c.status === 'escalated' ? idsOf(activeUsers('program_manager')) : regionOfficersOrManagers(child);

// loads the case only if this user may see it; otherwise answers 404 so ids are not revealed
async function loadCase(req) {
  const { id } = req.params;
  if (!UUID.test(id)) throw notFound();
  const c = await db('cases').where({ id }).first();
  if (!c) throw notFound();
  const child = await db('children').where({ id: c.child_id }).first();
  const u = req.user;
  const ok =
    (u.role === 'child' && child?.user_id === u.id) ||
    (u.role === 'sponsor' && c.sponsor_id === u.id) ||
    (u.role === 'field_officer' && !!u.region && child?.region === u.region) ||
    u.role === 'program_manager';
  if (!ok) throw notFound();
  return { c, child };
}

const caseDto = (r) => ({
  id: r.id, category: r.category, subject: r.subject, status: r.status,
  createdAt: r.created_at, updatedAt: r.updated_at,
  child: { id: r.child_id, code: r.code, fullName: r.child_name },
  sponsor: r.sponsor_id ? { id: r.sponsor_id, fullName: r.sponsor_name } : null,
});

const caseSelect = () =>
  db('cases as c')
    .join('children as ch', 'ch.id', 'c.child_id')
    .leftJoin('users as sp', 'sp.id', 'c.sponsor_id')
    .select(
      'c.id', 'c.category', 'c.subject', 'c.status', 'c.created_at', 'c.updated_at', 'c.sponsor_id',
      'ch.id as child_id', 'ch.code', 'ch.full_name as child_name', 'sp.full_name as sponsor_name',
    );

// ---------- handlers ----------
export async function list(req, res) {
  const u = req.user;
  const q = caseSelect().orderBy('c.updated_at', 'desc');
  if (req.query.status) q.where('c.status', String(req.query.status));

  if (u.role === 'child') q.where('ch.user_id', u.id);
  else if (u.role === 'sponsor') {
    q.where('c.sponsor_id', u.id).whereExists(function () {
      this.select(db.raw('1')).from('case_messages as m').whereRaw('m.case_id = c.id').andWhere('m.audience', 'sponsor');
    });
  } else if (u.role === 'field_officer') q.where('ch.region', u.region ?? '');
  else if (u.role !== 'program_manager') throw forbidden('You do not have access to reports.');

  res.json({ data: (await q).map(caseDto) });
}

export async function get(req, res) {
  const { c } = await loadCase(req);
  const row = await caseSelect().where('c.id', c.id).first();

  const mq = db('case_messages as m')
    .join('users as s', 's.id', 'm.sender_id')
    .where('m.case_id', c.id)
    .orderBy('m.created_at')
    .select('m.id', 'm.body', 'm.audience', 'm.created_at', 's.id as sender_id', 's.full_name', 's.role');
  const own = OWN_AUDIENCE[req.user.role];
  if (own) mq.where((w) => w.where('m.sender_id', req.user.id).orWhere('m.audience', own));

  const messages = (await mq).map((m) => ({
    id: m.id, body: m.body, audience: m.audience, createdAt: m.created_at,
    sender: { id: m.sender_id, fullName: m.full_name, role: m.role },
  }));
  res.json({ data: { case: caseDto(row), messages } });
}

export async function mySponsor(req, res) {
  const child = await myChild(req.user.id);
  if (!child) throw badRequest('Your account is not linked to a child record. Contact your administrator.');
  const sp = await activeSponsorship(child.id);
  const sponsor = sp ? await db('users').where({ id: sp.sponsor_id }).first() : null;
  // safeguarding: the child sees the sponsor's name only, never contact details
  res.json({
    data: {
      child: { id: child.id, code: child.code, fullName: child.full_name, region: child.region ?? null },
      sponsor: sponsor ? { fullName: sponsor.full_name, since: sp.created_at } : null,
    },
  });
}

export async function create(req, res) {
  const child = await myChild(req.user.id);
  if (!child) throw badRequest('Your account is not linked to a child record. Contact your administrator.');
  const { category, subject, body } = req.valid.body;
  const sp = await activeSponsorship(child.id);

  const row = await db.transaction(async (trx) => {
    const [c] = await trx('cases')
      .insert({ child_id: child.id, sponsor_id: sp?.sponsor_id ?? null, created_by: req.user.id, category, subject })
      .returning('*');
    await trx('case_messages').insert({ case_id: c.id, sender_id: req.user.id, audience: 'staff', body });
    return c;
  });

  await notify(await regionOfficersOrManagers(child), `New report from ${child.full_name}`, subject);
  await audit(req, 'CASE_CREATED', 'case', row.id);
  res.status(201).json({ success: true, data: { id: row.id } });
}

export async function reply(req, res) {
  const { c, child } = await loadCase(req);
  const u = req.user;
  const { body, audience } = req.valid.body;

  if (c.status === 'resolved') throw badRequest('This report is resolved.');
  if (!ALLOWED[u.role]?.includes(audience)) throw forbidden('You cannot send a message to that audience.');
  if (u.role === 'field_officer' && c.status === 'escalated' && audience !== 'staff') {
    throw forbidden('Escalated reports are answered by the Program Manager.');
  }
  if (audience === 'sponsor' && !c.sponsor_id) throw badRequest('This report has no sponsor.');

  await db('case_messages').insert({ case_id: c.id, sender_id: u.id, audience, body });
  await db('cases').where({ id: c.id }).update({ updated_at: db.fn.now() });

  let recipients = [];
  if (audience === 'child') recipients = [child.user_id];
  else if (audience === 'sponsor') recipients = [c.sponsor_id];
  else if (u.role === 'field_officer') recipients = await idsOf(activeUsers('program_manager'));
  else if (u.role === 'program_manager') recipients = await regionOfficersOrManagers(child);
  else recipients = await currentHandlers(c, child);
  await notify(recipients.filter((id) => id !== u.id), `New message: ${c.subject}`, `${u.full_name} sent a message.`);

  res.status(201).json({ success: true });
}

export async function escalate(req, res) {
  const { c, child } = await loadCase(req);
  if (c.status !== 'open') throw badRequest('Only open reports can be escalated.');

  await db.transaction(async (trx) => {
    await trx('cases').where({ id: c.id }).update({ status: 'escalated', updated_at: trx.fn.now() });
    await trx('case_messages').insert({ case_id: c.id, sender_id: req.user.id, audience: 'staff', body: req.valid.body.note });
  });
  await notify(
    await idsOf(activeUsers('program_manager')),
    `Escalated: ${c.subject}`,
    `${req.user.full_name} escalated a report about ${child.full_name}.`,
  );
  await audit(req, 'CASE_ESCALATED', 'case', c.id);
  res.json({ success: true });
}

export async function resolve(req, res) {
  const { c, child } = await loadCase(req);
  if (c.status === 'resolved') throw badRequest('This report is already resolved.');
  if (req.user.role === 'field_officer' && c.status !== 'open') {
    throw forbidden('Only the Program Manager can resolve escalated reports.');
  }
  await db('cases').where({ id: c.id }).update({ status: 'resolved', updated_at: db.fn.now() });
  await notify([child.user_id], `Resolved: ${c.subject}`, 'Your report was marked as resolved.');
  await audit(req, 'CASE_RESOLVED', 'case', c.id);
  res.json({ success: true });
}