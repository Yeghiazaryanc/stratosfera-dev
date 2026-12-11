import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { errorMessage, isApiError } from '@/lib/api-client';

/** Maps API fieldErrors onto form fields; returns a form-level message for the rest. */
export function applyServerErrors<T extends FieldValues>(
  err: unknown,
  fields: readonly Path<T>[],
  setError: UseFormSetError<T>,
): string {
  if (isApiError(err) && err.fieldErrors !== undefined) {
    let mapped = false;
    for (const field of fields) {
      const message = err.fieldErrors[field]?.[0];
      if (message !== undefined) {
        setError(field, { type: 'server', message });
        mapped = true;
      }
    }
    if (mapped) return '';
  }
  return errorMessage(err);
}
