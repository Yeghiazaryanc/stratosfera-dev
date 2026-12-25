import {
  NodeEnvSchema,
  PaddleEnvironmentSchema,
  PostgresUrlSchema,
  RedisUrlSchema,
  parseEnv,
} from '@stratosfera/shared';
import { EDGE_PROXY_SECRET_MIN_LENGTH } from '@stratosfera/shared/server';
import { z } from 'zod';
import { OAUTH_TOKEN_KEY_MIN_LENGTH } from '../lib/token-crypto';

/** Treats `FOO=` (empty) as unset so optional secrets can be blanked in .env files. */
const optionalNonEmpty = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v));

export const JWT_SECRET_MIN_LENGTH = 32;

const optionalEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.enum(values).optional(),
  );

/** Variables shared by the HTTP API and the background worker. */
const CommonEnvShape = {
  NODE_ENV: NodeEnvSchema,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: PostgresUrlSchema,
  REDIS_URL: RedisUrlSchema,
  /**
   * `true` → refuse to start when the DB role can bypass RLS, in any
   * environment. Production always enforces this; `false` cannot disable it.
   */
  ENFORCE_NON_BYPASS_RLS: z
    .enum(['true', 'false', ''])
    .optional()
    .transform((v) => v === 'true'),
  /** Public web origin (CORS; absolute dashboard links in notification emails). */
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  LLM_PROVIDER: optionalEnum(['openai', 'mock']),
  EMBEDDING_PROVIDER: optionalEnum(['openai', 'mock']),
  OPENAI_API_KEY: optionalNonEmpty,
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
  /** Vision / STT / TTS provider; unset → OpenAI when OPENAI_API_KEY is set, else mock. */
  MEDIA_PROVIDER: optionalEnum(['openai', 'mock']),
  OPENAI_VISION_MODEL: z.string().min(1).default('gpt-4o-mini'),
  OPENAI_STT_MODEL: z.string().min(1).default('gpt-4o-mini-transcribe'),
  OPENAI_TTS_MODEL: z.string().min(1).default('gpt-4o-mini-tts'),
  /** BullMQ Redis key prefix (tests use a random one for isolation). */
  BULLMQ_PREFIX: z
    .string()
    .regex(/^[a-z0-9:_-]{1,64}$/i)
    .default('bull'),
  // ---- Object storage: S3 / Cloudflare R2 when S3_BUCKET is set, local FS otherwise ----
  S3_BUCKET: optionalNonEmpty,
  S3_REGION: optionalNonEmpty,
  S3_ENDPOINT: optionalNonEmpty.pipe(z.url().optional()),
  S3_ACCESS_KEY_ID: optionalNonEmpty,
  S3_SECRET_ACCESS_KEY: optionalNonEmpty,
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false', ''])
    .optional()
    .transform((v) => v === 'true'),
  LOCAL_STORAGE_DIR: z.string().min(1).default('.tmp/stratosfera-storage'),
  // ---- Transactional email (booking reminders, Review Booster, waitlist alerts) ----
  // ---- Google Calendar (API: OAuth; worker: AI booking over WhatsApp / Instagram) ----
  CALENDAR_PROVIDER: optionalEnum(['google', 'mock']),
  GOOGLE_CLIENT_ID: optionalNonEmpty,
  GOOGLE_CLIENT_SECRET: optionalNonEmpty,
  /** Must match the OAuth client's authorized redirect URI (…/api/v1/integrations/google/callback). */
  GOOGLE_REDIRECT_URI: optionalNonEmpty.pipe(z.url().optional()),
  /** unset → Resend when RESEND_API_KEY is set, otherwise the mock (log) provider. */
  EMAIL_PROVIDER: optionalEnum(['resend', 'mock']),
  RESEND_API_KEY: optionalNonEmpty,
  EMAIL_FROM: z.string().trim().min(3).max(200).default('Stratosfera <noreply@stratosfera.io>'),
  // ---- Secrets at rest (OAuth tokens, outbound webhook signing secrets) ----
  JWT_ACCESS_SECRET: z.string().min(JWT_SECRET_MIN_LENGTH, {
    error: `Must be at least ${String(JWT_SECRET_MIN_LENGTH)} characters`,
  }),
  /** AES-256-GCM master secret for secrets at rest (required in production). */
  OAUTH_TOKEN_ENCRYPTION_KEY: optionalNonEmpty.pipe(
    z
      .string()
      .min(OAUTH_TOKEN_KEY_MIN_LENGTH, {
        error: `Must be at least ${String(OAUTH_TOKEN_KEY_MIN_LENGTH)} characters`,
      })
      .optional(),
  ),
  // ---- Meta (WhatsApp Cloud API + Coexistence, Instagram Direct) ----
  /** unset → graph when META_APP_ID + META_APP_SECRET are set, otherwise the mock provider. */
  META_PROVIDER: optionalEnum(['graph', 'mock']),
  META_APP_ID: optionalNonEmpty,
  META_APP_SECRET: optionalNonEmpty,
  META_WEBHOOK_VERIFY_TOKEN: optionalNonEmpty,
  META_GRAPH_API_VERSION: z
    .string()
    .regex(/^v\d{1,3}\.\d{1,2}$/u)
    .default('v22.0'),
  META_WHATSAPP_EMBEDDED_CONFIG_ID: optionalNonEmpty,
  META_REMINDER_TEMPLATE_NAME: z
    .string()
    .regex(/^[a-z0-9_]{1,512}$/u)
    .default('appointment_reminder_v1'),
  META_REVIEW_TEMPLATE_NAME: z
    .string()
    .regex(/^[a-z0-9_]{1,512}$/u)
    .default('visit_feedback_v1'),
  // ---- Billing: Paddle Billing v2 (Sprint 3B) ----
  /** unset → paddle when PADDLE_API_KEY + PADDLE_WEBHOOK_SECRET are set, otherwise mock. */
  BILLING_PROVIDER: optionalEnum(['paddle', 'mock']),
  PADDLE_ENV: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    PaddleEnvironmentSchema.default('sandbox'),
  ),
  PADDLE_API_KEY: optionalNonEmpty,
  /** Notification destination secret (HMAC of `Paddle-Signature`). */
  PADDLE_WEBHOOK_SECRET: optionalNonEmpty,
  /** Public client-side token for Paddle.js (safe to expose to the browser). */
  PADDLE_CLIENT_TOKEN: optionalNonEmpty,
  PADDLE_PRICE_STARTER: optionalNonEmpty,
  PADDLE_PRICE_PRO: optionalNonEmpty,
  PADDLE_PRICE_BUSINESS_VIP: optionalNonEmpty,
  // ---- Feedback & Ideas inbox (never hardcode a personal address) ----
  FEEDBACK_TO_EMAIL: optionalNonEmpty.pipe(z.email().optional()),
};

/** Resolved billing mode (same rule as Meta / LLM providers). */
export function resolveBillingMode(env: {
  BILLING_PROVIDER?: 'paddle' | 'mock' | undefined;
  PADDLE_API_KEY?: string | undefined;
  PADDLE_WEBHOOK_SECRET?: string | undefined;
}): 'paddle' | 'mock' {
  if (env.BILLING_PROVIDER !== undefined) return env.BILLING_PROVIDER;
  return env.PADDLE_API_KEY !== undefined && env.PADDLE_WEBHOOK_SECRET !== undefined
    ? 'paddle'
    : 'mock';
}

const PADDLE_REQUIRED_KEYS = [
  'PADDLE_API_KEY',
  'PADDLE_WEBHOOK_SECRET',
  'PADDLE_CLIENT_TOKEN',
  'PADDLE_PRICE_STARTER',
  'PADDLE_PRICE_PRO',
  'PADDLE_PRICE_BUSINESS_VIP',
] as const;

function requirePaddleWhenSelected(
  env: { BILLING_PROVIDER?: 'paddle' | 'mock' | undefined } & Partial<
    Record<(typeof PADDLE_REQUIRED_KEYS)[number], string | undefined>
  >,
  ctx: z.RefinementCtx,
): void {
  if (resolveBillingMode(env) !== 'paddle') return;
  for (const key of PADDLE_REQUIRED_KEYS) {
    if (env[key] === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: 'Required when BILLING_PROVIDER=paddle',
      });
    }
  }
}

/** Mock billing grants any plan for free, so production must never resolve to it. */
function rejectMockBillingInProduction(
  env: { NODE_ENV: string; BILLING_PROVIDER?: 'paddle' | 'mock' | undefined } & Partial<
    Record<(typeof PADDLE_REQUIRED_KEYS)[number], string | undefined>
  >,
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV !== 'production' || resolveBillingMode(env) !== 'mock') return;
  ctx.addIssue({
    code: 'custom',
    path: ['BILLING_PROVIDER'],
    message: 'Mock billing is not allowed in production; configure Paddle',
  });
  for (const key of PADDLE_REQUIRED_KEYS) {
    if (env[key] === undefined) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'Required in production' });
    }
  }
}

/**
 * Express `trust proxy`: `loopback` (default — the local Next.js rewrite proxy)
 * or the number of reverse-proxy hops in front of the API (`1` behind Caddy).
 */
export const TrustProxySchema = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.union([z.literal('loopback'), z.coerce.number().int().min(0).max(5)]).default('loopback'),
);
export type TrustProxySetting = z.infer<typeof TrustProxySchema>;

/** Resolved Meta mode (same rule as LLM / media providers). */
export function resolveMetaMode(env: {
  META_PROVIDER?: 'graph' | 'mock' | undefined;
  META_APP_ID?: string | undefined;
  META_APP_SECRET?: string | undefined;
}): 'graph' | 'mock' {
  if (env.META_PROVIDER !== undefined) return env.META_PROVIDER;
  return env.META_APP_ID !== undefined && env.META_APP_SECRET !== undefined ? 'graph' : 'mock';
}

function requireMetaGraphSecrets(
  env: {
    META_PROVIDER?: 'graph' | 'mock' | undefined;
    META_APP_ID?: string | undefined;
    META_APP_SECRET?: string | undefined;
    META_WEBHOOK_VERIFY_TOKEN?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (resolveMetaMode(env) !== 'graph') return;
  for (const key of ['META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'] as const) {
    if (env[key] === undefined) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'Required when META_PROVIDER=graph' });
    }
  }
}

function requireProductionSecrets(
  env: {
    NODE_ENV: string;
    OAUTH_TOKEN_ENCRYPTION_KEY?: string | undefined;
    EMAIL_PROVIDER?: 'resend' | 'mock' | undefined;
    RESEND_API_KEY?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV === 'production' && env.OAUTH_TOKEN_ENCRYPTION_KEY === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['OAUTH_TOKEN_ENCRYPTION_KEY'],
      message: 'Required in production',
    });
  }
  if (env.EMAIL_PROVIDER === 'resend' && env.RESEND_API_KEY === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['RESEND_API_KEY'],
      message: 'Required when EMAIL_PROVIDER=resend',
    });
  }
}

function requireS3WhenBucketSet(
  env: {
    S3_BUCKET?: string | undefined;
    S3_REGION?: string | undefined;
    S3_ACCESS_KEY_ID?: string | undefined;
    S3_SECRET_ACCESS_KEY?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (env.S3_BUCKET === undefined) return;
  for (const key of ['S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
    if (env[key] === undefined) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'Required when S3_BUCKET is set' });
    }
  }
}

function requireGoogleWhenSelected(
  env: {
    CALENDAR_PROVIDER?: 'google' | 'mock' | undefined;
    GOOGLE_CLIENT_ID?: string | undefined;
    GOOGLE_CLIENT_SECRET?: string | undefined;
    GOOGLE_REDIRECT_URI?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (env.CALENDAR_PROVIDER !== 'google') return;
  for (const key of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'] as const) {
    if (env[key] === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: 'Required when CALENDAR_PROVIDER=google',
      });
    }
  }
}

/**
 * The calendar OAuth callback checks a host-only cookie set on the web origin,
 * so in production Google must redirect to exactly that origin.
 */
function requireGoogleRedirectOnWebOrigin(
  env: { NODE_ENV: string; WEB_ORIGIN: string } & Parameters<typeof requireGoogleWhenSelected>[0],
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV !== 'production' || env.GOOGLE_REDIRECT_URI === undefined) return;
  if (env.CALENDAR_PROVIDER === 'mock') return;
  if (new URL(env.GOOGLE_REDIRECT_URI).origin === new URL(env.WEB_ORIGIN).origin) return;
  ctx.addIssue({
    code: 'custom',
    path: ['GOOGLE_REDIRECT_URI'],
    message: 'Must have the same origin (scheme, host, port) as WEB_ORIGIN in production',
  });
}

/** Without it every user behind the web tier would share one login rate limit. */
function requireEdgeProxySecretInProduction(
  env: { NODE_ENV: string; EDGE_PROXY_SECRET?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (env.NODE_ENV !== 'production' || env.EDGE_PROXY_SECRET !== undefined) return;
  ctx.addIssue({
    code: 'custom',
    path: ['EDGE_PROXY_SECRET'],
    message: 'Required in production (same value as in the web deployment)',
  });
}

export const ApiEnvSchema = z
  .object({
    ...CommonEnvShape,
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    TRUST_PROXY: TrustProxySchema,
    /** Verifies the client IP signed by the web tier (`apps/web/src/proxy.ts`). */
    EDGE_PROXY_SECRET: optionalNonEmpty.pipe(
      z
        .string()
        .min(EDGE_PROXY_SECRET_MIN_LENGTH, {
          error: `Must be at least ${String(EDGE_PROXY_SECRET_MIN_LENGTH)} characters`,
        })
        .optional(),
    ),
  })
  .superRefine(requireEdgeProxySecretInProduction)
  .superRefine(requireGoogleRedirectOnWebOrigin)
  .superRefine(requireS3WhenBucketSet)
  .superRefine(requireProductionSecrets)
  .superRefine(requireMetaGraphSecrets)
  .superRefine(requireGoogleWhenSelected)
  .superRefine(requirePaddleWhenSelected)
  .superRefine(rejectMockBillingInProduction);

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function loadApiEnv(source?: Readonly<Record<string, string | undefined>>): ApiEnv {
  return parseEnv(ApiEnvSchema, source);
}

export const WorkerEnvSchema = z
  .object(CommonEnvShape)
  .superRefine(requireS3WhenBucketSet)
  .superRefine(requireProductionSecrets)
  .superRefine(requireMetaGraphSecrets)
  .superRefine(requireGoogleWhenSelected)
  .superRefine(requirePaddleWhenSelected)
  .superRefine(rejectMockBillingInProduction);

export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function loadWorkerEnv(source?: Readonly<Record<string, string | undefined>>): WorkerEnv {
  return parseEnv(WorkerEnvSchema, source);
}

/** The subset of env the provider/storage factories need (shared by API and worker). */
export type RuntimeEnv = WorkerEnv;
