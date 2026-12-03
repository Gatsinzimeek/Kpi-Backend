import { z } from 'zod';
import { email } from '../auth/auth.schemas.js';

const optionalText = (min, msg) => z.string().trim().min(min, msg).optional().or(z.literal(''));

export const createBody = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must contain at least 2 characters').optional(),
    email,
    role: z.enum(['sponsor', 'field_officer', 'program_manager', 'admin', 'child']),
    phone: optionalText(9, 'Enter a valid phone number'),
    region: z.string().trim().max(80).optional().or(z.literal('')),
    childId: z.string().min(1).optional(),
  })
  .refine((d) => d.role === 'child' || !!d.fullName, { message: 'Full name is required', path: ['fullName'] })
  .refine((d) => d.role !== 'child' || !!d.childId, { message: 'Select the child for this account', path: ['childId'] })
  .refine((d) => d.role !== 'field_officer' || !!d.region, { message: 'Region is required for field officers', path: ['region'] });

export const updateBody = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must contain at least 2 characters').optional(),
    phone: z.string().trim().min(9, 'Enter a valid phone number').nullable().optional(),
    role: z.enum(['sponsor', 'field_officer', 'program_manager', 'admin']).optional(),
    region: z.string().trim().max(80).nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'Nothing to update' });