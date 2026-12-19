import { z } from 'zod';
import { CategoryInputSchema } from './categories';
import { nonEmptyPatch } from './common';
import { MinorAmountSchema, SupportedCurrencySchema } from './currency';
import { CursorPaginationQuerySchema, cursorPageSchema } from './pagination';

/**
 * How a service's price is defined: `SET` → `priceMinor` is the real price;
 * `FREE` → explicitly free; `UNSET` → not filled in yet (template starter
 * services) — never quote it as 0, the team confirms it.
 */
export const PRICE_STATUSES = ['SET', 'FREE', 'UNSET'] as const;
export const PriceStatusSchema = z.enum(PRICE_STATUSES);
export type PriceStatus = z.infer<typeof PriceStatusSchema>;

/** `priceMinor` exposed to clients / the AI: null when the price is not filled in. */
export function quotablePriceMinor(priceMinor: number, priceStatus: PriceStatus): number | null {
  if (priceStatus === 'UNSET') return null;
  return priceStatus === 'FREE' ? 0 : priceMinor;
}

export const ServiceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.number().int(),
  priceMinor: z.number().int(),
  priceStatus: PriceStatusSchema,
  currency: SupportedCurrencySchema,
  category: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ServiceDto = z.infer<typeof ServiceSchema>;

export const ServicePageSchema = cursorPageSchema(ServiceSchema);
export type ServicePage = z.infer<typeof ServicePageSchema>;

const ServiceFields = {
  name: z.string().trim().min(1, { error: 'Enter a service name' }).max(120),
  description: z.string().trim().max(1000).nullable(),
  durationMinutes: z
    .number({ error: 'Enter a duration' })
    .int()
    .min(5, { error: 'Minimum 5 minutes' })
    .max(1440, { error: 'Maximum 24 hours' }),
  priceMinor: MinorAmountSchema,
  priceStatus: PriceStatusSchema,
  currency: SupportedCurrencySchema,
  category: CategoryInputSchema,
  isActive: z.boolean(),
};

const FREE_OR_UNSET_WITH_PRICE = 'A free or not-yet-priced service cannot have a price';

/** `FREE` / `UNSET` services carry no amount; omitted status → `SET`. */
function priceConsistent(v: {
  priceMinor?: number | undefined;
  priceStatus?: PriceStatus | undefined;
}): boolean {
  return v.priceStatus === undefined || v.priceStatus === 'SET' || !v.priceMinor;
}

export const CreateServiceRequestSchema = z
  .object({
    ...ServiceFields,
    description: ServiceFields.description.optional(),
    priceStatus: ServiceFields.priceStatus.default('SET'),
    category: ServiceFields.category.optional(),
    isActive: ServiceFields.isActive.default(true),
  })
  .refine(priceConsistent, { error: FREE_OR_UNSET_WITH_PRICE, path: ['priceMinor'] });
export type CreateServiceRequest = z.infer<typeof CreateServiceRequestSchema>;

export const UpdateServiceRequestSchema = nonEmptyPatch(
  z.object({
    name: ServiceFields.name.optional(),
    description: ServiceFields.description.optional(),
    durationMinutes: ServiceFields.durationMinutes.optional(),
    priceMinor: ServiceFields.priceMinor.optional(),
    priceStatus: ServiceFields.priceStatus.optional(),
    currency: ServiceFields.currency.optional(),
    category: ServiceFields.category.optional(),
    isActive: ServiceFields.isActive.optional(),
  }),
).refine(priceConsistent, { error: FREE_OR_UNSET_WITH_PRICE, path: ['priceMinor'] });
export type UpdateServiceRequest = z.infer<typeof UpdateServiceRequestSchema>;

export const ListServicesQuerySchema = CursorPaginationQuerySchema.extend({
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type ListServicesQuery = z.infer<typeof ListServicesQuerySchema>;

// ------------------------------------------------------------------
// Bulk import (.csv / .xlsx)
// ------------------------------------------------------------------

export const SERVICES_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const SERVICES_IMPORT_MAX_ROWS = 200;

export const ServiceImportModeSchema = z.enum(['merge', 'replace']);
export type ServiceImportMode = z.infer<typeof ServiceImportModeSchema>;

export const ServiceImportFieldsSchema = z.object({
  mode: ServiceImportModeSchema.default('merge'),
});

/** One validated spreadsheet row (price already converted to minor units). */
export const ServiceImportRowSchema = z.object({
  name: ServiceFields.name,
  description: ServiceFields.description,
  durationMinutes: ServiceFields.durationMinutes,
  priceMinor: ServiceFields.priceMinor,
  currency: ServiceFields.currency,
});
export type ServiceImportRow = z.infer<typeof ServiceImportRowSchema>;

export const ServiceImportResultSchema = z.object({
  mode: ServiceImportModeSchema,
  totalRows: z.number().int(),
  created: z.number().int(),
  updated: z.number().int(),
  deactivated: z.number().int(),
});
export type ServiceImportResult = z.infer<typeof ServiceImportResultSchema>;

/** Field-error key for a spreadsheet cell: `rows.<1-based data row>.<field>`. */
export function serviceImportErrorKey(row: number, field: string): string {
  return `rows.${String(row)}.${field}`;
}
