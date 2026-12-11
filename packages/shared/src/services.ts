import { z } from 'zod';
import { nonEmptyPatch } from './common';
import { MinorAmountSchema, SupportedCurrencySchema } from './currency';
import { CursorPaginationQuerySchema, cursorPageSchema } from './pagination';

export const ServiceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.number().int(),
  priceMinor: z.number().int(),
  currency: SupportedCurrencySchema,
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
  currency: SupportedCurrencySchema,
  isActive: z.boolean(),
};

export const CreateServiceRequestSchema = z.object({
  ...ServiceFields,
  description: ServiceFields.description.optional(),
  isActive: ServiceFields.isActive.default(true),
});
export type CreateServiceRequest = z.infer<typeof CreateServiceRequestSchema>;

export const UpdateServiceRequestSchema = nonEmptyPatch(
  z.object({
    name: ServiceFields.name.optional(),
    description: ServiceFields.description.optional(),
    durationMinutes: ServiceFields.durationMinutes.optional(),
    priceMinor: ServiceFields.priceMinor.optional(),
    currency: ServiceFields.currency.optional(),
    isActive: ServiceFields.isActive.optional(),
  }),
);
export type UpdateServiceRequest = z.infer<typeof UpdateServiceRequestSchema>;

export const ListServicesQuerySchema = CursorPaginationQuerySchema.extend({
  activeOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type ListServicesQuery = z.infer<typeof ListServicesQuerySchema>;
