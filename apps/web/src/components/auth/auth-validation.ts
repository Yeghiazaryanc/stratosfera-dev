import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@stratosfera/shared';
import type { FieldError } from 'react-hook-form';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { fmt } from '@/lib/i18n/format';

export type AuthFieldKind = 'email' | 'password' | 'confirmPassword';

/**
 * Localizes a field error from the shared Zod schemas. `zodResolver` puts the
 * Zod issue code in `error.type`; server-mapped errors (`type: 'server'`) keep
 * their message.
 */
export function localizeAuthError(
  error: FieldError | undefined,
  kind: AuthFieldKind,
  t: Dictionary,
): string | undefined {
  if (error === undefined) return undefined;
  const v = t.auth.validation;
  if (error.type === 'server') return error.message ?? v.required;
  if (kind === 'email') return v.invalidEmail;
  if (kind === 'confirmPassword') {
    return error.type === 'too_small' ? v.required : v.passwordsMismatch;
  }
  switch (error.type) {
    case 'too_small':
      return fmt(v.passwordTooShort, { min: PASSWORD_MIN_LENGTH });
    case 'too_big':
      return fmt(v.passwordTooLong, { max: PASSWORD_MAX_LENGTH });
    default:
      return v.passwordWeak;
  }
}
