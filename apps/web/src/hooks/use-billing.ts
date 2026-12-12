'use client';

import {
  type BillingSummaryResponse,
  BillingSummaryResponseSchema,
  CancelResponseSchema,
  CheckoutResponseSchema,
  type FeedbackRequest,
  FeedbackResponseSchema,
  type PlanTier,
  PortalResponseSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useBilling() {
  return useQuery({
    queryKey: queryKeys.billing,
    queryFn: ({ signal }) => apiJson('/api/v1/billing', BillingSummaryResponseSchema, { signal }),
  });
}

/** Writes a fresh summary into the cache and refreshes the dashboard banner / meter. */
function useApplyBilling() {
  const queryClient = useQueryClient();
  return async (billing: BillingSummaryResponse | null) => {
    if (billing !== null) queryClient.setQueryData(queryKeys.billing, billing);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.billing }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
    ]);
  };
}

export function useCheckout() {
  const apply = useApplyBilling();
  return useMutation({
    mutationFn: (plan: PlanTier) =>
      apiJson('/api/v1/billing/checkout', CheckoutResponseSchema, {
        method: 'POST',
        body: { plan },
      }),
    onSuccess: async (result) => {
      if (result.kind === 'updated') await apply(result.billing);
    },
  });
}

/** After a Paddle.js checkout completes, the webhook updates the plan shortly after. */
export function useRefreshBilling() {
  const apply = useApplyBilling();
  return () => apply(null);
}

export function usePortal() {
  return useMutation({
    mutationFn: () =>
      apiJson('/api/v1/billing/portal', PortalResponseSchema, { method: 'POST', body: {} }),
  });
}

export function useCancelSubscription() {
  const apply = useApplyBilling();
  return useMutation({
    mutationFn: () =>
      apiJson('/api/v1/billing/cancel', CancelResponseSchema, { method: 'POST', body: {} }),
    onSuccess: async (result) => {
      await apply(result.billing);
    },
  });
}

export function useSubmitFeedback() {
  return useMutation({
    mutationFn: (body: FeedbackRequest) =>
      apiJson('/api/v1/feedback', FeedbackResponseSchema, { method: 'POST', body }),
  });
}
