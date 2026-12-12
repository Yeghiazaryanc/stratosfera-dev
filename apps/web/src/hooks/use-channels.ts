'use client';

import {
  type ChannelStatusItem,
  ChannelStatusItemSchema,
  ChannelsResponseSchema,
  type ConnectInstagramRequest,
  type ConnectWhatsAppRequest,
  type SimulateMetaRequest,
  SimulateMetaResponseSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useChannels(options: { staleTime?: number } = {}) {
  return useQuery({
    queryKey: queryKeys.channels,
    queryFn: ({ signal }) => apiJson('/api/v1/channels', ChannelsResponseSchema, { signal }),
    ...(options.staleTime !== undefined && { staleTime: options.staleTime }),
  });
}

function useChannelMutationCallbacks() {
  const queryClient = useQueryClient();
  return {
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.channels }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
      ]);
    },
  };
}

export function useConnectWhatsApp() {
  const callbacks = useChannelMutationCallbacks();
  return useMutation({
    mutationFn: (body: ConnectWhatsAppRequest): Promise<ChannelStatusItem> =>
      apiJson('/api/v1/channels/meta/whatsapp/connect', ChannelStatusItemSchema, {
        method: 'POST',
        body,
      }),
    ...callbacks,
  });
}

export function useConnectInstagram() {
  const callbacks = useChannelMutationCallbacks();
  return useMutation({
    mutationFn: (body: ConnectInstagramRequest): Promise<ChannelStatusItem> =>
      apiJson('/api/v1/channels/meta/instagram/connect', ChannelStatusItemSchema, {
        method: 'POST',
        body,
      }),
    ...callbacks,
  });
}

export function useDisconnectChannel() {
  const callbacks = useChannelMutationCallbacks();
  return useMutation({
    mutationFn: (type: 'WHATSAPP' | 'INSTAGRAM') =>
      apiVoid(`/api/v1/channels/${type}/disconnect`, { method: 'POST' }),
    ...callbacks,
  });
}

/** Demo mode only: runs Meta-shaped payloads through the real signed pipeline. */
export function useSimulateMeta() {
  return useMutation({
    mutationFn: (body: SimulateMetaRequest) =>
      apiJson('/api/v1/channels/meta/simulate', SimulateMetaResponseSchema, {
        method: 'POST',
        body,
      }),
  });
}
