import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { audit } from '../../middleware/audit.js';
import { notFound } from '../../utils/AppError.js';

const r = Router();
r.use(requireAuth);
const idParam = z.object({ id: z.uuid() });

r.get('/', validate({ query: z.object({ type: z.enum(['kpi_alert', 'task', 'message', 'system']).optional(), unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().max(100).default(50) }) }), async (req, res) => {
  const q = req.valid.query;
  const rows = await db('notifications').where({ user_id: req.user.id })
    .modify((b) => { if (q.type) b.where({ type: q.type }); if (q.unread === 'true') b.whereNull('read_at'); })
    .orderBy('created_at', 'desc').limit(q.limit);
  const [{ count }] = await db('notifications').where({ user_id: req.user.id }).whereNull('read_at').count();
  res.json({ data: rows.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, read: !!n.read_at, createdAt: n.created_at })), meta: { unreadCount: Number(count) } });
});
r.patch('/:id/read', validate({ params: idParam }), async (req, res) => {
  const n = await db('notifications').where({ id: req.valid.params.id, user_id: req.user.id }).update({ read_at: db.fn.now() });
  if (!n) throw notFound('Notification not found');
  res.json({ success: true });
});
r.post('/read-all', async (req, res) => {
  await db('notifications').where({ user_id: req.user.id }).whereNull('read_at').update({ read_at: db.fn.now() });
  res.json({ success: true });
});
r.delete('/:id', validate({ params: idParam }), async (req, res) => {
  await db('notifications').where({ id: req.valid.params.id, user_id: req.user.id }).del();
  res.json({ success: true });
});

// Broadcast announcement (program manager / admin)
r.post('/broadcast', requireRole('program_manager', 'admin'),
  validate({ body: z.object({ title: z.string().trim().min(2), body: z.string().trim().min(2), roles: z.array(z.enum(['sponsor', 'field_officer', 'program_manager', 'admin'])).min(1) }) }), async (req, res) => {
    const { title, body, roles } = req.valid.body;
    const users = await db('users').whereIn('role', roles).where({ status: 'active' }).select('id');
    if (users.length) await db.batchInsert('notifications', users.map((u) => ({ user_id: u.id, type: 'system', title, body })), 500);
    await audit(req, 'BROADCAST_SENT', 'notification', null, { roles, recipients: users.length });
    res.status(201).json({ success: true, recipients: users.length });
  });

export default r;
