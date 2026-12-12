'use client';

import {
  type WaitlistEntryDto,
  WaitlistEntrySchema,
  WaitlistPageSchema,
  type WaitlistStatus,
} from '@stratosfera/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const PAGE_SIZE = 25;

/** `ALL` shows every status; otherwise the list is filtered server-side. */
export type WaitlistFilter = WaitlistStatus | 'ALL';

export function useWaitlist(filter: WaitlistFilter) {
  return useInfiniteQuery({
    queryKey: queryKeys.waitlistList(filter),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (filter !== 'ALL') params.set('status', filter);
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiJson(`/api/v1/waitlist?${params.toString()}`, WaitlistPageSchema, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useUpdateWaitlistStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      status,
    }: {
      id: string;
      status: WaitlistStatus;
    }): Promise<WaitlistEntryDto> =>
      apiJson(`/api/v1/waitlist/${id}`, WaitlistEntrySchema, {
        method: 'PATCH',
        body: { status },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.waitlist });
    },
  });
}
