import { NodeEnvSchema, PostgresUrlSchema, RedisUrlSchema, parseEnv } from '@stratosfera/shared';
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
};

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

export const ApiEnvSchema = z
  .object({
    ...CommonEnvShape,
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    WEB_ORIGIN: z.url().default('http://localhost:3000'),
    // ---- Google Calendar (mock provider when client id / secret are unset) ----
    CALENDAR_PROVIDER: optionalEnum(['google', 'mock']),
    GOOGLE_CLIENT_ID: optionalNonEmpty,
    GOOGLE_CLIENT_SECRET: optionalNonEmpty,
    /** Must match the OAuth client's authorized redirect URI (…/api/v1/integrations/google/callback). */
    GOOGLE_REDIRECT_URI: optionalNonEmpty.pipe(z.url().optional()),
  })
  .superRefine(requireS3WhenBucketSet)
  .superRefine(requireProductionSecrets)
  .superRefine((env, ctx) => {
    if (env.CALENDAR_PROVIDER === 'google') {
      for (const key of [
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'GOOGLE_REDIRECT_URI',
      ] as const) {
        if (env[key] === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Required when CALENDAR_PROVIDER=google',
          });
        }
      }
    }
  });

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function loadApiEnv(source?: Readonly<Record<string, string | undefined>>): ApiEnv {
  return parseEnv(ApiEnvSchema, source);
}

export const WorkerEnvSchema = z
  .object(CommonEnvShape)
  .superRefine(requireS3WhenBucketSet)
  .superRefine(requireProductionSecrets);

export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function loadWorkerEnv(source?: Readonly<Record<string, string | undefined>>): WorkerEnv {
  return parseEnv(WorkerEnvSchema, source);
}

/** The subset of env the provider/storage factories need (shared by API and worker). */
export type RuntimeEnv = WorkerEnv;
