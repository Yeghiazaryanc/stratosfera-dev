import { z } from 'zod';
import { CursorPaginationQuerySchema, cursorPageSchema } from './pagination';
import { LocalDateSchema } from './bookings';

export const WAITLIST_STATUSES = ['OPEN', 'NOTIFIED', 'BOOKED', 'CANCELLED'] as const;
export const WaitlistStatusSchema = z.enum(WAITLIST_STATUSES);
export type WaitlistStatus = z.infer<typeof WaitlistStatusSchema>;

export const WaitlistEntrySchema = z.object({
  id: z.uuid(),
  status: WaitlistStatusSchema,
  contactId: z.uuid(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  customerEmail: z.string().nullable(),
  serviceId: z.uuid().nullable(),
  serviceName: z.string().nullable(),
  preferredDate: z.string().nullable(),
  preferredTimeNote: z.string().nullable(),
  notes: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WaitlistEntryDto = z.infer<typeof WaitlistEntrySchema>;

export const WaitlistPageSchema = cursorPageSchema(WaitlistEntrySchema);
export type WaitlistPage = z.infer<typeof WaitlistPageSchema>;

export const ListWaitlistQuerySchema = CursorPaginationQuerySchema.extend({
  status: WaitlistStatusSchema.optional(),
});
export type ListWaitlistQuery = z.infer<typeof ListWaitlistQuerySchema>;

export const UpdateWaitlistStatusRequestSchema = z.object({
  status: WaitlistStatusSchema,
});
export type UpdateWaitlistStatusRequest = z.infer<typeof UpdateWaitlistStatusRequestSchema>;

export const WAITLIST_TIME_NOTE_MAX_LENGTH = 200;

/** Shared field rules for creating an entry (AI tool + service input). */
export const WaitlistPreferenceSchema = z.object({
  serviceId: z.uuid().optional(),
  preferredDate: LocalDateSchema.optional(),
  preferredTimeNote: z.string().trim().min(1).max(WAITLIST_TIME_NOTE_MAX_LENGTH).optional(),
  notes: z.string().trim().min(1).max(1000).optional(),
});
