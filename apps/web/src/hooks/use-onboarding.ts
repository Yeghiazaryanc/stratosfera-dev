'use client';

import { OnboardingStatusSchema } from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

/** Per-user voice-concierge state (`users.onboarding_completed_at`). */
export function useOnboardingStatus() {
  return useQuery({
    queryKey: queryKeys.onboardingStatus,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      apiJson('/api/v1/onboarding/status', OnboardingStatusSchema, { signal }),
  });
}

/** Idempotent: finishing or skipping the tour both mark it complete. */
export function useCompleteOnboarding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiJson('/api/v1/onboarding/complete', OnboardingStatusSchema, { method: 'POST' }),
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.onboardingStatus, status);
    },
  });
}

/** Same-origin narration audio (cached server-side per provider / locale / step). */
export function onboardingAudioUrl(locale: string, step: number): string {
  return `/api/v1/onboarding/audio/${locale}/${String(step)}`;
}
