'use client';

import { AiConfigResponseSchema, type UpdateAiConfigRequest } from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useAiConfig() {
  return useQuery({
    queryKey: queryKeys.aiConfig,
    queryFn: ({ signal }) => apiJson('/api/v1/ai-config', AiConfigResponseSchema, { signal }),
  });
}

export function useUpdateAiConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateAiConfigRequest) =>
      apiJson('/api/v1/ai-config', AiConfigResponseSchema, { method: 'PATCH', body: patch }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.aiConfig, data);
    },
  });
}
