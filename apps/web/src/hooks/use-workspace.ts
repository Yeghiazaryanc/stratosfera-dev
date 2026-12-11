'use client';

import { type UpdateWorkspaceRequest, WorkspaceSchema } from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useWorkspace() {
  return useQuery({
    queryKey: queryKeys.workspace,
    queryFn: ({ signal }) => apiJson('/api/v1/workspace', WorkspaceSchema, { signal }),
  });
}

export function useUpdateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateWorkspaceRequest) =>
      apiJson('/api/v1/workspace', WorkspaceSchema, { method: 'PATCH', body: patch }),
    onSuccess: async (workspace) => {
      queryClient.setQueryData(queryKeys.workspace, workspace);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
}
