'use client';

import {
  type MessageDto,
  MessagePageSchema,
  SandboxConversationListSchema,
  SandboxConversationSchema,
  type SendSandboxMessageRequest,
  SendSandboxMessageResponseSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const MESSAGE_PAGE_SIZE = 100;

export function useSandboxConversations() {
  return useQuery({
    queryKey: queryKeys.sandboxConversations,
    queryFn: ({ signal }) =>
      apiJson('/api/v1/sandbox/conversations', SandboxConversationListSchema, { signal }),
  });
}

/** Latest page of a thread, returned oldest → newest for display. */
export function useSandboxMessages(conversationId: string | null) {
  return useQuery({
    queryKey: queryKeys.sandboxMessages(conversationId ?? 'none'),
    enabled: conversationId !== null,
    queryFn: async ({ signal }): Promise<MessageDto[]> => {
      const page = await apiJson(
        `/api/v1/sandbox/conversations/${conversationId ?? ''}/messages?limit=${String(MESSAGE_PAGE_SIZE)}`,
        MessagePageSchema,
        { signal },
      );
      return [...page.items].reverse();
    },
  });
}

export function useCreateConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiJson('/api/v1/sandbox/conversations', SandboxConversationSchema, { method: 'POST' }),
    onSuccess: async (conversation) => {
      queryClient.setQueryData(queryKeys.sandboxMessages(conversation.id), []);
      await queryClient.invalidateQueries({ queryKey: queryKeys.sandboxConversations });
    },
  });
}

export function useDeleteConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiVoid(`/api/v1/sandbox/conversations/${id}`, { method: 'DELETE' }),
    onSuccess: async (_data, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.sandboxMessages(id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.sandboxConversations });
    },
  });
}

export function useSendSandboxMessage(conversationId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SendSandboxMessageRequest) => {
      if (conversationId === null) throw new Error('No active sandbox session');
      return apiJson(
        `/api/v1/sandbox/conversations/${conversationId}/messages`,
        SendSandboxMessageResponseSchema,
        { method: 'POST', body: input },
      );
    },
    onSuccess: (result) => {
      if (conversationId === null) return;
      queryClient.setQueryData<MessageDto[]>(queryKeys.sandboxMessages(conversationId), (prev) => [
        ...(prev ?? []),
        result.userMessage,
        result.assistantMessage,
      ]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiConfig });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary });
      void queryClient.invalidateQueries({ queryKey: queryKeys.bookings });
    },
    onError: () => {
      // The customer message (and a SYSTEM note on provider failure) may have been persisted.
      if (conversationId !== null) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.sandboxMessages(conversationId) });
      }
    },
  });
}
