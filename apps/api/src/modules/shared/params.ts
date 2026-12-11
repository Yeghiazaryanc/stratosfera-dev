import { AppError } from '@stratosfera/shared';
import type { z } from 'zod';

/**
 * Validates route params. A malformed id cannot name an existing row, so it is
 * reported as 404 (same as a missing or foreign id) rather than 400.
 */
export function parseIdParams<T extends z.ZodType>(
  params: unknown,
  schema: T,
  resource: string,
): z.infer<T> {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new AppError('NOT_FOUND', `${resource} not found`);
  return parsed.data;
}
