'use client';

import {
  type CreateServiceRequest,
  ServiceImportResultSchema,
  type ServiceImportMode,
  ServicePageSchema,
  ServiceSchema,
  type UpdateServiceRequest,
} from '@stratosfera/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiForm, apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const PAGE_SIZE = 50;

export function useServices() {
  return useInfiniteQuery({
    queryKey: queryKeys.services,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiJson(`/api/v1/services?${params.toString()}`, ServicePageSchema, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

function useInvalidateServices() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.services }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
    ]);
}

/** Bulk CSV / XLSX catalog import (all rows or nothing). */
export function useImportServices() {
  const invalidate = useInvalidateServices();
  return useMutation({
    mutationFn: ({ file, mode }: { file: File; mode: ServiceImportMode }) => {
      const form = new FormData();
      form.set('mode', mode);
      form.set('file', file, file.name);
      return apiForm('/api/v1/services/import', form, ServiceImportResultSchema);
    },
    onSuccess: invalidate,
  });
}

export function useCreateService() {
  const invalidate = useInvalidateServices();
  return useMutation({
    mutationFn: (input: CreateServiceRequest) =>
      apiJson('/api/v1/services', ServiceSchema, { method: 'POST', body: input }),
    onSuccess: invalidate,
  });
}

export function useUpdateService() {
  const invalidate = useInvalidateServices();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateServiceRequest }) =>
      apiJson(`/api/v1/services/${id}`, ServiceSchema, { method: 'PATCH', body: patch }),
    onSuccess: invalidate,
  });
}

export function useDeactivateService() {
  const invalidate = useInvalidateServices();
  return useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/v1/services/${id}`, ServiceSchema, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}
