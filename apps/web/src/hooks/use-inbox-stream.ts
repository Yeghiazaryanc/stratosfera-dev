'use client';

import { INBOX_EVENT_TYPES, InboxStreamEventSchema, InboxSummarySchema } from '@stratosfera/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { apiJson, isApiError } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const STREAM_PATH = '/api/v1/inbox/stream';
const MAX_BACKOFF_MS = 30_000;

export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_BACKOFF_MS, 1_000 * 2 ** attempt);
  // ±20% jitter so many tabs do not reconnect in lockstep after a deploy.
  return Math.round(base * (0.8 + random() * 0.4));
}

/**
 * Live Inbox events over SSE (ids only; the query cache refetches through the
 * authenticated API). Mounted once in the dashboard shell so sidebar badges
 * stay live on every page. On error the stream is closed and re-opened with
 * exponential backoff; before reconnecting, an authenticated ping runs through
 * `apiJson`, which performs the single-flight token refresh if the access
 * cookie expired (EventSource cannot refresh by itself).
 */
export function useInboxStream(enabled: boolean): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const controller = new AbortController();
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const invalidateLists = () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.inboxLists }),
        queryClient.invalidateQueries({ queryKey: queryKeys.inboxSummary }),
      ]);

    const onEvent = (event: MessageEvent<unknown>) => {
      if (typeof event.data !== 'string') return;
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) return;
        throw err;
      }
      const parsed = InboxStreamEventSchema.safeParse(json);
      if (!parsed.success) return;
      const { type, conversationId } = parsed.data;
      if (type === 'channels.updated') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.channels });
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary });
        return;
      }
      void invalidateLists();
      if (conversationId !== null) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.inboxConversation(conversationId),
        });
        if (type === 'message.created') {
          void queryClient.invalidateQueries({ queryKey: queryKeys.inboxMessages(conversationId) });
        }
      }
    };

    const connect = () => {
      if (controller.signal.aborted) return;
      const es = new EventSource(STREAM_PATH);
      source = es;
      es.onopen = () => {
        // Events may have been missed while disconnected: refetch once.
        if (attempt > 0) {
          void invalidateLists();
          void queryClient.invalidateQueries({ queryKey: queryKeys.inbox });
        }
        attempt = 0;
      };
      for (const type of INBOX_EVENT_TYPES) es.addEventListener(type, onEvent);
      es.onerror = () => {
        es.close();
        source = null;
        scheduleReconnect();
      };
    };

    const pingThenConnect = async () => {
      try {
        const summary = await apiJson('/api/v1/inbox/summary', InboxSummarySchema, {
          signal: controller.signal,
        });
        queryClient.setQueryData(queryKeys.inboxSummary, summary);
      } catch (err: unknown) {
        // Offline keeps backing off; an expired session is redirected to /login
        // by the global handler; unmount aborts the ping. Anything else is a bug.
        if (!isApiError(err) && !controller.signal.aborted) throw err;
      }
      connect();
    };

    const scheduleReconnect = () => {
      if (controller.signal.aborted) return;
      const delay = reconnectDelayMs(attempt);
      attempt += 1;
      timer = setTimeout(() => {
        timer = null;
        void pingThenConnect();
      }, delay);
    };

    connect();
    return () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
      source?.close();
    };
  }, [enabled, queryClient]);
}
