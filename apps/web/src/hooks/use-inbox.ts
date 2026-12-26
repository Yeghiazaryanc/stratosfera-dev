'use client';

import {
  type ConversationMode,
  type InboxConversation,
  InboxConversationPageSchema,
  InboxConversationSchema,
  type InboxMessage,
  InboxMessagePageSchema,
  InboxSummarySchema,
  type MetaChannelType,
  SendAgentMessageResponseSchema,
} from '@stratosfera/shared';
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { SendAttempt } from '@/lib/agent-send-key';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const LIST_PAGE_SIZE = 25;
const MESSAGE_PAGE_SIZE = 40;

export interface InboxFilter {
  mode: ConversationMode | 'ALL';
  channel: MetaChannelType | 'ALL';
  search: string;
}

function filterKey(filter: InboxFilter): string {
  return `${filter.mode}|${filter.channel}|${filter.search}`;
}

export function useInboxConversations(filter: InboxFilter) {
  return useInfiniteQuery({
    queryKey: queryKeys.inboxList(filterKey(filter)),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(LIST_PAGE_SIZE) });
      if (filter.mode !== 'ALL') params.set('mode', filter.mode);
      if (filter.channel !== 'ALL') params.set('channel', filter.channel);
      if (filter.search !== '') params.set('search', filter.search);
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiJson(
        `/api/v1/inbox/conversations?${params.toString()}`,
        InboxConversationPageSchema,
        {
          signal,
        },
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useInboxConversation(id: string | null) {
  return useQuery({
    queryKey: queryKeys.inboxConversation(id ?? 'none'),
    enabled: id !== null,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/inbox/conversations/${id ?? ''}`, InboxConversationSchema, { signal }),
  });
}

/** Pages newest → oldest; the first page also marks the thread read server-side. */
export function useInboxMessages(id: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.inboxMessages(id ?? 'none'),
    enabled: id !== null,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(MESSAGE_PAGE_SIZE) });
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiJson(
        `/api/v1/inbox/conversations/${id ?? ''}/messages?${params.toString()}`,
        InboxMessagePageSchema,
        { signal },
      );
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** Oldest → newest for display. */
export function flattenMessages(
  data: InfiniteData<{ items: InboxMessage[] }> | undefined,
): InboxMessage[] {
  if (data === undefined) return [];
  return data.pages.flatMap((p) => p.items).reverse();
}

export function useInboxSummary() {
  return useQuery({
    queryKey: queryKeys.inboxSummary,
    queryFn: ({ signal }) => apiJson('/api/v1/inbox/summary', InboxSummarySchema, { signal }),
    staleTime: 30_000,
  });
}

function useConversationUpdated() {
  const queryClient = useQueryClient();
  return async (conversation: InboxConversation) => {
    queryClient.setQueryData(queryKeys.inboxConversation(conversation.id), conversation);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.inboxLists }),
      queryClient.invalidateQueries({ queryKey: queryKeys.inboxSummary }),
    ]);
  };
}

export function useSetConversationMode(id: string) {
  const onUpdated = useConversationUpdated();
  return useMutation({
    mutationFn: (mode: ConversationMode) =>
      apiJson(`/api/v1/inbox/conversations/${id}/mode`, InboxConversationSchema, {
        method: 'PATCH',
        body: { mode },
      }),
    onSuccess: onUpdated,
  });
}

/** The conversation is a variable: a send may finish after the agent opened another chat. */
export function useSendAgentMessage() {
  const queryClient = useQueryClient();
  const onUpdated = useConversationUpdated();
  return useMutation({
    mutationFn: (input: { conversationId: string; attempt: SendAttempt }) =>
      apiJson(
        `/api/v1/inbox/conversations/${input.conversationId}/messages`,
        SendAgentMessageResponseSchema,
        {
          method: 'POST',
          body: { body: input.attempt.body, idempotencyKey: input.attempt.key },
        },
      ),
    onSuccess: async (result, { conversationId }) => {
      await Promise.all([
        onUpdated(result.conversation),
        queryClient.invalidateQueries({ queryKey: queryKeys.inboxMessages(conversationId) }),
      ]);
    },
  });
}

export function useMarkConversationRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiVoid(`/api/v1/inbox/conversations/${id}/read`, { method: 'POST' }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.inboxLists }),
        queryClient.invalidateQueries({ queryKey: queryKeys.inboxSummary }),
      ]);
    },
  });
}
