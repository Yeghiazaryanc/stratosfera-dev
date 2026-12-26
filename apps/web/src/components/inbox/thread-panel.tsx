'use client';

import type { ConversationMode } from '@stratosfera/shared';
import { ArrowLeftIcon, BotIcon, Loader2Icon, PauseCircleIcon, UserRoundIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  flattenMessages,
  useInboxConversation,
  useInboxMessages,
  useSetConversationMode,
} from '@/hooks/use-inbox';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { formatTime } from '@/lib/i18n/date-format';
import { fmt } from '@/lib/i18n/format';
import type { ReplyDraft } from '@/lib/reply-drafts';
import { AgentComposer } from './agent-composer';
import { ChannelIcon } from './channel-icon';
import { InboxMessageList } from './inbox-message-list';
import { channelLabel, contactName, handoffReasonLabel } from './inbox-labels';

/** Presentational clock for the pause countdown (no data fetching; SSE updates the row). */
function useNowTick(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, intervalMs);
    return () => {
      window.clearInterval(id);
    };
  }, [intervalMs]);
  return now;
}

function ThreadSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" aria-busy="true">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-16 w-2/3" />
      <Skeleton className="ml-auto h-16 w-2/3" />
      <Skeleton className="h-12 w-1/2" />
    </div>
  );
}

export function ThreadPanel({
  conversationId,
  onBack,
  draft,
  onDraftChange,
  onSend,
}: {
  conversationId: string;
  onBack: () => void;
  draft: ReplyDraft;
  onDraftChange: (text: string) => void;
  onSend: () => void;
}) {
  const { t, locale } = useI18n();
  const nowMs = useNowTick(30_000);
  const conversation = useInboxConversation(conversationId);
  const messages = useInboxMessages(conversationId);
  const setMode = useSetConversationMode(conversationId);

  if (conversation.isPending || messages.isPending) return <ThreadSkeleton />;
  const reloading = conversation.isFetching || messages.isFetching;
  const reload = () => {
    void conversation.refetch();
    void messages.refetch();
  };
  // Only without anything to show: a failed refresh must not hide the open thread.
  if (conversation.data === undefined || messages.data === undefined) {
    return (
      <div className="p-4">
        <ErrorState
          error={conversation.error ?? messages.error}
          title={t.inbox.threadError}
          retrying={reloading}
          onRetry={reload}
        />
      </div>
    );
  }

  const conv = conversation.data;
  const human = conv.mode === 'HUMAN';
  const name = contactName(t, conv.contact);
  const subtitle = conv.contact.phone ?? channelLabel(t, conv.channelType);

  const timed = conv.pauseKind === 'timed' && conv.aiPausedUntil !== null;
  const pausedUntilMs = timed ? Date.parse(conv.aiPausedUntil ?? '') : Number.NaN;
  const minutesLeft = Math.max(0, Math.ceil((pausedUntilMs - nowMs) / 60_000));

  const changeMode = (next: ConversationMode) => {
    if (setMode.isPending) return;
    setMode.mutate(next, {
      onSuccess: () => {
        toast.success(next === 'HUMAN' ? t.inbox.tookOver : t.inbox.returnedToAi);
      },
      onError: (err) => {
        toast.error(t.inbox.modeError, { description: errorMessage(err) });
      },
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-w-0 flex-wrap items-center gap-2 border-b bg-card px-2 py-2 md:px-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={onBack}
          aria-label={t.inbox.back}
        >
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1 basis-40">
          <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            <ChannelIcon channel={conv.channelType} />
            <span className="sr-only">{channelLabel(t, conv.channelType)}: </span>
            <span className="truncate">{name}</span>
          </h2>
          <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {timed ? (
            <Badge
              variant="info"
              title={handoffReasonLabel(t, conv.handoffReason)}
              aria-live="polite"
            >
              <PauseCircleIcon aria-hidden="true" />
              <span className="max-w-64 truncate">
                {minutesLeft > 0
                  ? `${fmt(t.inbox.pausedUntil, {
                      time: formatTime(locale, conv.aiPausedUntil ?? ''),
                    })} · ${fmt(t.inbox.pausedMinutesLeft, { n: minutesLeft })}`
                  : t.inbox.pausedResuming}
              </span>
            </Badge>
          ) : human ? (
            <Badge variant="warning" title={handoffReasonLabel(t, conv.handoffReason)}>
              <UserRoundIcon aria-hidden="true" />
              <span className="max-w-48 truncate">
                {t.inbox.handedOver} · {handoffReasonLabel(t, conv.handoffReason)}
              </span>
            </Badge>
          ) : (
            <Badge variant="success">
              <BotIcon aria-hidden="true" />
              {t.inbox.aiActive}
            </Badge>
          )}
          {(!human || timed) && (
            <Button
              variant={human ? 'outline' : 'default'}
              size="sm"
              onClick={() => {
                changeMode('HUMAN');
              }}
              disabled={setMode.isPending}
              className="min-h-9"
            >
              {setMode.isPending && setMode.variables === 'HUMAN' && (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              )}
              {t.inbox.takeOver}
            </Button>
          )}
          {human && (
            <Button
              size="sm"
              onClick={() => {
                changeMode('AI');
              }}
              disabled={setMode.isPending}
              className="min-h-9"
            >
              {setMode.isPending && setMode.variables === 'AI' && (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              )}
              {t.inbox.resumeAi}
            </Button>
          )}
        </div>
      </header>
      <InboxMessageList
        messages={flattenMessages(messages.data)}
        hasOlder={messages.hasNextPage}
        loadingOlder={messages.isFetchingNextPage}
        onLoadOlder={() => {
          void messages.fetchNextPage();
        }}
      />
      {(conversation.isError || messages.isError) && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-t bg-danger-soft px-3 py-1.5 text-xs text-danger-soft-foreground"
        >
          <span className="min-w-0">{t.inbox.threadError}</span>
          <Button variant="outline" size="sm" onClick={reload} disabled={reloading}>
            {t.common.retry}
          </Button>
        </div>
      )}
      <AgentComposer
        mode={conv.mode}
        canReplyFreeform={conv.canReplyFreeform}
        draft={draft}
        onTextChange={onDraftChange}
        onSend={onSend}
      />
    </div>
  );
}
