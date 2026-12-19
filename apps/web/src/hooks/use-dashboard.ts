'use client';

import {
  type ApplyTemplateRequest,
  ApplyTemplateResponseSchema,
  type CatalogLocale,
  DashboardSummaryResponseSchema,
  type IndustryKey,
  TemplateCatalogResponseSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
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

/**
 * Template catalog in ONE content language. `locale: null` lets the API pick
 * the workspace default (hy → hy, otherwise en); the response echoes it.
 */
export function useTemplateCatalog(locale: CatalogLocale | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.templates(locale ?? 'default'),
    enabled,
    staleTime: 60_000,
    queryFn: ({ signal }) =>
      apiJson(
        locale === null
          ? '/api/v1/templates/catalog'
          : `/api/v1/templates/catalog?locale=${locale}`,
        TemplateCatalogResponseSchema,
        { signal },
      ),
  });
}

export function useApplyTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key, ...body }: ApplyTemplateRequest & { key: IndustryKey }) =>
      apiJson(`/api/v1/templates/${key}/apply`, ApplyTemplateResponseSchema, {
        method: 'POST',
        body,
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
        queryClient.invalidateQueries({ queryKey: queryKeys.services }),
        queryClient.invalidateQueries({ queryKey: queryKeys.aiConfig }),
        queryClient.invalidateQueries({ queryKey: queryKeys.knowledgeSources }),
        queryClient.invalidateQueries({ queryKey: ['templates'] }),
      ]);
    },
  });
}
