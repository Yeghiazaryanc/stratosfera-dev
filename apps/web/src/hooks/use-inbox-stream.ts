'use client';

import {
  INBOX_EVENT_TYPES,
  INBOX_STREAM_REPLACED_EVENT,
  InboxStreamEventSchema,
  InboxSummarySchema,
} from '@stratosfera/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { apiJson, isApiError } from '@/lib/api-client';
import { type PingOutcome, createInboxStreamController } from '@/lib/inbox-stream-controller';
import { queryKeys } from '@/lib/query-keys';

const STREAM_PATH = '/api/v1/inbox/stream';

/** Maps the pre-reconnect ping failure to a reconnect decision. */
export function pingOutcomeOf(err: unknown): PingOutcome {
  if (!isApiError(err)) throw err;
  if (err.status === 401 || err.code === 'UNAUTHENTICATED') return 'unauthenticated';
  if (err.status === 429 || err.code === 'RATE_LIMITED') return 'rate_limited';
  return 'retry';
}

/**
 * Live Inbox events over SSE (ids only; the query cache refetches through the
 * authenticated API). Mounted once in the dashboard shell so sidebar badges
 * stay live on every page and client-side navigation keeps a single stream.
 * Reconnect, `replaced`, hidden-tab and auth rules live in
 * `createInboxStreamController`.
 */
export function useInboxStream(enabled: boolean): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;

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

    const stream = createInboxStreamController({
      open(handlers) {
        const es = new EventSource(STREAM_PATH);
        es.onopen = () => {
          handlers.onOpen();
        };
        es.onerror = () => {
          es.close();
          handlers.onError();
        };
        for (const type of INBOX_EVENT_TYPES) es.addEventListener(type, onEvent);
        es.addEventListener(INBOX_STREAM_REPLACED_EVENT, () => {
          es.close();
          handlers.onReplaced();
        });
        return es;
      },
      async ping(signal) {
        try {
          const summary = await apiJson('/api/v1/inbox/summary', InboxSummarySchema, { signal });
          queryClient.setQueryData(queryKeys.inboxSummary, summary);
          return 'ok';
        } catch (err: unknown) {
          // Unmount aborted the ping: the stopped controller ignores the outcome.
          if (signal.aborted) return 'retry';
          // An expired session is also redirected to /login by the global handler.
          return pingOutcomeOf(err);
        }
      },
      isHidden: () => document.visibilityState === 'hidden',
      onResync() {
        void invalidateLists();
        void queryClient.invalidateQueries({ queryKey: queryKeys.inbox });
      },
    });

    const onVisibility = () => {
      stream.visibilityChanged();
    };
    const onFocus = () => {
      stream.focused();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    stream.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      stream.stop();
    };
  }, [enabled, queryClient]);
}
