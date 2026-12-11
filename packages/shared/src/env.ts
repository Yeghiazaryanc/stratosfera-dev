import { z } from 'zod';

export class EnvValidationError extends Error {
  readonly invalidKeys: readonly string[];

  constructor(invalidKeys: readonly string[], details: string) {
    super(`Invalid environment configuration:\n${details}`);
    this.name = 'EnvValidationError';
    this.invalidKeys = invalidKeys;
  }
}

/**
 * Validates an env source (defaults to `process.env`) against a Zod schema.
 * Reports only variable names and issue messages — never values (secrets).
 */
export function parseEnv<TSchema extends z.ZodType>(
  schema: TSchema,
  source: Readonly<Record<string, string | undefined>> = process.env,
): z.infer<TSchema> {
  const result = schema.safeParse(source);
  if (result.success) {
    return result.data;
  }
  const invalidKeys = [...new Set(result.error.issues.map((i) => i.path.map(String).join('.')))];
  const details = result.error.issues
    .map((i) => `  - ${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
    .join('\n');
  throw new EnvValidationError(invalidKeys, details);
}

export const NodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

export const PostgresUrlSchema = z
  .url()
  .refine((v) => v.startsWith('postgresql://') || v.startsWith('postgres://'), {
    error: 'Must be a postgresql:// URL',
  });

export const RedisUrlSchema = z
  .url()
  .refine((v) => v.startsWith('redis://') || v.startsWith('rediss://'), {
    error: 'Must be a redis:// or rediss:// URL',
  });
