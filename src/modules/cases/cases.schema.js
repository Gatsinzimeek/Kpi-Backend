import { z } from 'zod';

export const createBody = z.object({
  category: z.enum(['fees_paid', 'issue', 'other']),
  subject: z.string().trim().min(3, 'Add a short subject').max(150),
  body: z.string().trim().min(3, 'Write your message').max(2000),
});

export const replyBody = z.object({
  body: z.string().trim().min(1, 'Write a message').max(2000),
  audience: z.enum(['staff', 'child', 'sponsor']),
});

export const escalateBody = z.object({
  note: z.string().trim().min(3, 'Add a note explaining why you are escalating').max(2000),
});