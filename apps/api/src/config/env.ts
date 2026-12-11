import { NodeEnvSchema, PostgresUrlSchema, RedisUrlSchema, parseEnv } from '@stratosfera/shared';
import { z } from 'zod';

/** Treats `FOO=` (empty) as unset so optional secrets can be blanked in .env files. */
const optionalNonEmpty = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v));

export const JWT_SECRET_MIN_LENGTH = 32;

export const ApiEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: PostgresUrlSchema,
  REDIS_URL: RedisUrlSchema,
  JWT_ACCESS_SECRET: z.string().min(JWT_SECRET_MIN_LENGTH, {
    error: `Must be at least ${String(JWT_SECRET_MIN_LENGTH)} characters`,
  }),
  WEB_ORIGIN: z.url().default('http://localhost:3000'),
  LLM_PROVIDER: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.enum(['openai', 'mock']).optional(),
  ),
  OPENAI_API_KEY: optionalNonEmpty,
  OPENAI_BASE_URL: z.url().default('https://api.openai.com/v1'),
});

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function loadApiEnv(source?: Readonly<Record<string, string | undefined>>): ApiEnv {
  return parseEnv(ApiEnvSchema, source);
}
