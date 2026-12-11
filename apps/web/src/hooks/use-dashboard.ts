'use client';

import {
  type ApplyTemplateRequest,
  ApplyTemplateResponseSchema,
  DashboardSummaryResponseSchema,
  type IndustryTemplateSlug,
  IndustryTemplateListResponseSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import type { ActiveLocale } from '@/lib/i18n/config';
import { queryKeys } from '@/lib/query-keys';

/**
 * `staleTime` defaults to 0 for the overview page (services / knowledge /
 * sandbox edits elsewhere change it); passive consumers such as the sidebar
 * channel badges pass a longer window to avoid refetching on every mount.
 */
export function useDashboardSummary({ staleTime = 0 }: { staleTime?: number } = {}) {
  return useQuery({
    queryKey: queryKeys.dashboardSummary,
    staleTime,
    queryFn: ({ signal }) =>
      apiJson('/api/v1/dashboard/summary', DashboardSummaryResponseSchema, { signal }),
  });
}

export function useTemplates(locale: ActiveLocale, enabled = true) {
  return useQuery({
    queryKey: queryKeys.templates(locale),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/templates?locale=${locale}`, IndustryTemplateListResponseSchema, {
        signal,
      }),
  });
}

export function useApplyTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, ...body }: ApplyTemplateRequest & { slug: IndustryTemplateSlug }) =>
      apiJson(`/api/v1/templates/${slug}/apply`, ApplyTemplateResponseSchema, {
        method: 'POST',
        body,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
        queryClient.invalidateQueries({ queryKey: queryKeys.services }),
        queryClient.invalidateQueries({ queryKey: queryKeys.aiConfig }),
        queryClient.invalidateQueries({ queryKey: queryKeys.knowledgeSources }),
      ]);
    },
  });
}
