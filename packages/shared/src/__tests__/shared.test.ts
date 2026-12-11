import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  CursorPaginationQuerySchema,
  EnvValidationError,
  PAGINATION_DEFAULT_LIMIT,
  parseEnv,
  toFieldErrors,
} from '../index';

describe('CursorPaginationQuerySchema', () => {
  it('defaults limit to 20', () => {
    expect(CursorPaginationQuerySchema.parse({}).limit).toBe(PAGINATION_DEFAULT_LIMIT);
  });

  it('coerces string limits and rejects > 100', () => {
    expect(CursorPaginationQuerySchema.parse({ limit: '50' }).limit).toBe(50);
    expect(CursorPaginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(CursorPaginationQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });
});

describe('parseEnv', () => {
  const schema = z.object({ PORT: z.coerce.number().int(), SECRET: z.string().min(8) });

  it('returns parsed env', () => {
    expect(parseEnv(schema, { PORT: '4000', SECRET: 'longenough' })).toEqual({
      PORT: 4000,
      SECRET: 'longenough',
    });
  });

  it('throws without leaking values', () => {
    const run = () => parseEnv(schema, { PORT: 'abc', SECRET: 'short' });
    expect(run).toThrow(EnvValidationError);
    expect(run).not.toThrow(/short/);
  });
});

describe('AppError', () => {
  it('maps code to HTTP status and keeps field errors', () => {
    const parsed = z.object({ name: z.string() }).safeParse({});
    expect(parsed.success).toBe(false);
    const fieldErrors = parsed.success ? {} : toFieldErrors(parsed.error);
    const err = new AppError('VALIDATION_ERROR', 'Invalid input', { fieldErrors });
    expect(err.status).toBe(400);
    expect(Object.keys(err.fieldErrors ?? {})).toEqual(['name']);
  });
});
