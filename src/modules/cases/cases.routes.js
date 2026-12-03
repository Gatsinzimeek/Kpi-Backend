import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../../middleware/auth.js';
import * as s from './cases.schema.js';
import * as c from './cases.controller.js';

const r = Router();
r.get('/', c.list);
r.get('/my-sponsor', requireRole('child'), c.mySponsor);          // before /:id
r.post('/', requireRole('child'), validate({ body: s.createBody }), c.create);
r.get('/:id', c.get);
r.post('/:id/messages', validate({ body: s.replyBody }), c.reply);
r.post('/:id/escalate', requireRole('field_officer'), validate({ body: s.escalateBody }), c.escalate);
r.post('/:id/resolve', requireRole('field_officer', 'program_manager'), c.resolve);
export default r;