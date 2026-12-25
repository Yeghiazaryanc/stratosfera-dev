import { z } from 'zod';
import { ConnectionStatusSchema } from './calendar';
import { MetaProviderModeSchema } from './meta';

export const ChannelKindSchema = z.enum(['WHATSAPP', 'INSTAGRAM', 'GOOGLE_CALENDAR']);
export type ChannelKind = z.infer<typeof ChannelKindSchema>;

export const ChannelStatusItemSchema = z.object({
  type: ChannelKindSchema,
  connected: z.boolean(),
  status: ConnectionStatusSchema,
  /** Business-facing label (e.g. the business phone number or IG username). */
  displayName: z.string().nullable(),
  /** WhatsApp phone number id / Instagram account id (never a customer identifier). */
  externalAccountId: z.string().nullable(),
  wabaId: z.string().nullable(),
  coexistenceEnabled: z.boolean(),
  /** `graph` / `mock` for Meta channels, `google` / `mock` for the calendar. */
  mode: z.string(),
  lastSyncAt: z.string().nullable(),
});
export type ChannelStatusItem = z.infer<typeof ChannelStatusItemSchema>;

export const EmbeddedSignupConfigSchema = z.object({
  appId: z.string(),
  configId: z.string(),
  graphApiVersion: z.string(),
});
export type EmbeddedSignupConfig = z.infer<typeof EmbeddedSignupConfigSchema>;

export const ChannelsResponseSchema = z.object({
  metaMode: MetaProviderModeSchema,
  items: z.array(ChannelStatusItemSchema),
  embeddedSignupConfig: EmbeddedSignupConfigSchema.nullable(),
});
export type ChannelsResponse = z.infer<typeof ChannelsResponseSchema>;

const MetaIdSchema = z
  .string()
  .trim()
  .regex(/^\d{3,32}$/u, { error: 'Must be a numeric Meta id' });
const AccessTokenSchema = z.string().trim().min(20).max(4096);
const DisplayNameSchema = z.string().trim().min(1).max(100);

/** WhatsApp connect: Meta Embedded Signup (Coexistence-ready), manual token, or the demo mock. */
export const ConnectWhatsAppRequestSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('embedded_signup'),
    code: z.string().trim().min(1).max(2048),
    /** From the SDK `WA_EMBEDDED_SIGNUP` session-info event. */
    wabaId: MetaIdSchema.optional(),
    phoneNumberId: MetaIdSchema.optional(),
    coexistence: z.boolean().default(false),
  }),
  z.object({
    method: z.literal('manual'),
    accessToken: AccessTokenSchema,
    wabaId: MetaIdSchema,
    phoneNumberId: MetaIdSchema,
    displayName: DisplayNameSchema.optional(),
    coexistence: z.boolean().default(false),
  }),
  z.object({ method: z.literal('mock'), coexistence: z.boolean().default(true) }),
]);
export type ConnectWhatsAppRequest = z.infer<typeof ConnectWhatsAppRequestSchema>;

export const ConnectInstagramRequestSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('oauth'),
    code: z.string().trim().min(1).max(2048),
    redirectUri: z.url().optional(),
  }),
  z.object({
    method: z.literal('manual'),
    accessToken: AccessTokenSchema,
    igAccountId: MetaIdSchema,
    /** Optional extra check: the token must belong to this Facebook Page. */
    pageId: MetaIdSchema.optional(),
    displayName: DisplayNameSchema.optional(),
  }),
  z.object({ method: z.literal('mock') }),
]);
export type ConnectInstagramRequest = z.infer<typeof ConnectInstagramRequestSchema>;

export const DisconnectChannelParamsSchema = z.object({
  type: z
    .string()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(['WHATSAPP', 'INSTAGRAM'])),
});

export const SIMULATION_SCENARIOS = [
  'whatsapp_message',
  'whatsapp_burst',
  'instagram_message',
  'coexistence_echo',
] as const;
export const SimulationScenarioSchema = z.enum(SIMULATION_SCENARIOS);
export type SimulationScenario = z.infer<typeof SimulationScenarioSchema>;

export const SimulateMetaRequestSchema = z.object({
  scenario: SimulationScenarioSchema,
  /** Optional custom text (single message / echo); bursts use canned texts. */
  text: z.string().trim().min(1).max(1000).optional(),
  /** Simulated customer number suffix so several demo customers can coexist. */
  customer: z.number().int().min(1).max(9).default(1),
});
export type SimulateMetaRequest = z.infer<typeof SimulateMetaRequestSchema>;

export const SimulateMetaResponseSchema = z.object({ enqueued: z.number().int() });
export type SimulateMetaResponse = z.infer<typeof SimulateMetaResponseSchema>;
