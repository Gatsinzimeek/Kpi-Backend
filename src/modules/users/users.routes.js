import { Router } from 'express';
import { z } from 'zod';
import { db } from '../../db/knex.js';
import { requireAuth, requireRole, publicUser } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import * as s from './users.schemas.js';
import * as c from './users.controller.js';

const r = Router();
r.use(requireAuth);

// ---- own profile (any role) ----
r.get('/me', (req, res) => res.json({ data: publicUser(req.user) }));
r.patch('/me',
  validate({ body: z.object({ fullName: z.string().trim().min(2).optional(), phone: z.string().trim().min(9).optional() }) }),
  async (req, res) => {
    const { fullName, phone } = req.valid.body;
    const [u] = await db('users').where({ id: req.user.id })
      .update({ full_name: fullName ?? req.user.full_name, phone: phone ?? req.user.phone, updated_at: db.fn.now() }).returning('*');
    res.json({ data: publicUser(u) });
  });

// ---- admin only: everything below ----
r.use(requireRole('admin'));

// static paths first, parameter routes after
r.get('/', c.list);
r.get('/pending', c.listPending);
r.get('/children-available', c.childrenAvailable);
r.get('/regions', c.regions);
r.post('/', validate({ body: s.createBody }), c.create);
r.post('/:id/approve', c.approveUser);
r.post('/:id/reject', c.rejectUser);
r.post('/:id/resend-invite', c.resendInvite);
r.patch('/:id', validate({ body: s.updateBody }), c.update);
r.delete('/:id', c.deactivate);

export default r;