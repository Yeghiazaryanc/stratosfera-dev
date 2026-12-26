import { isApiError } from '@/lib/api-client';

export interface TurnFailure {
  title: 'budgetReached' | 'planRequired' | 'slowDown' | 'aiFailed';
  /** Retrying cannot help without a plan, so Billing is offered instead. */
  action: 'retry' | 'billing';
}

/** How a failed sandbox turn is shown (`title` is a key of the `sandbox` dictionary). */
export function describeTurnFailure(err: unknown): TurnFailure {
  if (!isApiError(err)) return { title: 'aiFailed', action: 'retry' };
  switch (err.code) {
    case 'SUBSCRIPTION_REQUIRED':
      return { title: 'planRequired', action: 'billing' };
    case 'TOKEN_BUDGET_EXCEEDED':
      return { title: 'budgetReached', action: 'retry' };
    case 'RATE_LIMITED':
      return { title: 'slowDown', action: 'retry' };
    default:
      return { title: 'aiFailed', action: 'retry' };
  }
}
