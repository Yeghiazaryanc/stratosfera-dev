import { NodeEnvSchema, PostgresUrlSchema, RedisUrlSchema, parseEnv } from '@stratosfera/shared';
import { z } from 'zod';

export const ApiEnvSchema = z.object({
  NODE_ENV: NodeEnvSchema,
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: PostgresUrlSchema,
  REDIS_URL: RedisUrlSchema,
});

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function loadApiEnv(source?: Readonly<Record<string, string | undefined>>): ApiEnv {
  return parseEnv(ApiEnvSchema, source);
}
