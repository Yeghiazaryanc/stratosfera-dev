import { ForgotPasswordInputSchema, NewPasswordSchema } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { getDictionary } from '@/lib/i18n/dictionaries';
import { localizeAuthError } from '../auth-validation';

const en = getDictionary('en');
const hy = getDictionary('hy');

/** Mirrors what zodResolver stores: `type` is the Zod issue code. */
function firstIssueType(result: { success: boolean; error?: { issues: { code: string }[] } }) {
  return result.error?.issues[0]?.code ?? 'none';
}

describe('localizeAuthError', () => {
  it('maps password issue codes from the shared schema to localized messages', () => {
    const tooShort = firstIssueType(NewPasswordSchema.safeParse('a1'));
    const weak = firstIssueType(NewPasswordSchema.safeParse('lettersonly'));
    expect(localizeAuthError({ type: tooShort }, 'password', en)).toBe('Use at least 8 characters');
    expect(localizeAuthError({ type: weak }, 'password', hy)).toBe(hy.auth.validation.passwordWeak);
  });

  it('localizes email and confirmation errors', () => {
    const invalid = firstIssueType(ForgotPasswordInputSchema.safeParse({ email: 'x' }));
    expect(localizeAuthError({ type: invalid }, 'email', hy)).toBe(hy.auth.validation.invalidEmail);
    expect(localizeAuthError({ type: 'custom' }, 'confirmPassword', en)).toBe(
      en.auth.validation.passwordsMismatch,
    );
    expect(localizeAuthError({ type: 'too_small' }, 'confirmPassword', en)).toBe(
      en.auth.validation.required,
    );
  });

  it('keeps server messages and returns undefined without an error', () => {
    expect(localizeAuthError({ type: 'server', message: 'From API' }, 'password', en)).toBe(
      'From API',
    );
    expect(localizeAuthError(undefined, 'email', en)).toBeUndefined();
  });
});
