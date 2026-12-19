import { z } from 'zod';
import { TimezoneSchema } from './business-hours';
import { LanguageCodeSchema, nonEmptyPatch } from './common';
import { SupportedCurrencySchema } from './currency';

export const TenantStatusSchema = z.enum(['TRIAL', 'ACTIVE', 'SUSPENDED']);

export const WorkspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  timezone: z.string(),
  currency: SupportedCurrencySchema,
  defaultLanguage: LanguageCodeSchema,
  status: TenantStatusSchema,
  /** Friday 20:00 local Weekly Win email (opt-out). */
  weeklyWinEnabled: z.boolean(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const UpdateWorkspaceRequestSchema = nonEmptyPatch(
  z.object({
    name: z.string().trim().min(2).max(80).optional(),
    timezone: TimezoneSchema.optional(),
    currency: SupportedCurrencySchema.optional(),
    defaultLanguage: LanguageCodeSchema.optional(),
    weeklyWinEnabled: z.boolean().optional(),
  }),
);
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceRequestSchema>;

/** Curated timezones offered in the settings UI (any valid IANA zone is accepted by the API). */
export const COMMON_TIMEZONES = [
  'Asia/Yerevan',
  'Europe/Moscow',
  'Asia/Tbilisi',
  'Asia/Dubai',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
] as const;
