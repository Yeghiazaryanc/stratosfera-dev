import { describe, expect, it } from 'vitest';
import {
  ForgotPasswordInputSchema,
  PasswordResetJobPayloadSchema,
  RegisterRequestSchema,
  ResetPasswordInputSchema,
} from '../auth';
import { HTTP_STATUS_BY_ERROR_CODE } from '../errors';

const TOKEN = 'a'.repeat(43);

describe('ForgotPasswordInputSchema', () => {
  it('trims and lowercases the email', () => {
    expect(ForgotPasswordInputSchema.parse({ email: '  Owner@Example.COM ' })).toEqual({
      email: 'owner@example.com',
    });
  });

  it('rejects malformed emails', () => {
    expect(ForgotPasswordInputSchema.safeParse({ email: 'not-an-email' }).success).toBe(false);
    expect(ForgotPasswordInputSchema.safeParse({}).success).toBe(false);
  });
});

describe('ResetPasswordInputSchema', () => {
  it('accepts a valid token and strong password', () => {
    expect(
      ResetPasswordInputSchema.safeParse({ token: TOKEN, password: 'NewPass123' }).success,
    ).toBe(true);
  });

  it('enforces token length bounds', () => {
    const parse = (token: string) =>
      ResetPasswordInputSchema.safeParse({ token, password: 'NewPass123' }).success;
    expect(parse('a'.repeat(31))).toBe(false);
    expect(parse('a'.repeat(32))).toBe(true);
    expect(parse('a'.repeat(256))).toBe(true);
    expect(parse('a'.repeat(257))).toBe(false);
  });

  it('reuses the exact registration password rules', () => {
    for (const password of [
      'short1',
      'lettersonly',
      '12345678',
      'Valid1234',
      'x'.repeat(130) + '1',
    ]) {
      const register = RegisterRequestSchema.shape.password.safeParse(password).success;
      const reset = ResetPasswordInputSchema.shape.password.safeParse(password).success;
      expect(reset).toBe(register);
    }
  });
});

describe('PasswordResetJobPayloadSchema', () => {
  it('allows a null user (unknown email → no-op job)', () => {
    expect(
      PasswordResetJobPayloadSchema.safeParse({ userId: null, locale: null, correlationId: 'c-1' })
        .success,
    ).toBe(true);
  });

  it('maps INVALID_OR_EXPIRED_TOKEN to HTTP 400', () => {
    expect(HTTP_STATUS_BY_ERROR_CODE.INVALID_OR_EXPIRED_TOKEN).toBe(400);
  });
});
