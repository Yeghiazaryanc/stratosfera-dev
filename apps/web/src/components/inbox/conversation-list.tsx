'use client';

import type { InboxConversation } from '@stratosfera/shared';
import { BotIcon, Loader2Icon, PauseCircleIcon, UserRoundIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';
import { ChannelIcon } from './channel-icon';
import { channelLabel, contactInitials, contactName, formatListTime } from './inbox-labels';

function ConversationRow({
  conversation,
  selected,
  onSelect,
}: {
  conversation: InboxConversation;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const name = contactName(t, conversation.contact);
  const unread = conversation.unreadCount > 0;
  const human = conversation.mode === 'HUMAN';
  const preview = conversation.lastMessagePreview ?? t.inbox.noPreview;
  const prefix =
    conversation.lastMessageSenderType === 'AI'
      ? `${t.inbox.ai}: `
      : conversation.lastMessageSenderType === 'AGENT'
        ? `${t.inbox.team}: `
        : '';
  return (
    <li>
      <button
        type="button"
        onClick={() => {
          onSelect(conversation.id);
        }}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'flex w-full min-w-0 items-start gap-3 border-b px-3 py-3 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
          selected ? 'bg-sidebar-accent' : 'hover:bg-muted/60',
        )}
      >
        <span
          className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground"
          aria-hidden="true"
        >
          {contactInitials(name)}
          <span className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full border bg-card">
            <ChannelIcon channel={conversation.channelType} className="size-3" />
          </span>
        </span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-sm', unread && 'font-semibold')}>
              {name}
            </span>
            <time
              dateTime={conversation.lastMessageAt}
              className={cn(
                'shrink-0 text-xs',
                unread ? 'font-medium text-foreground' : 'text-muted-foreground',
              )}
            >
              {formatListTime(conversation.lastMessageAt, locale)}
            </time>
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-xs',
                unread ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {prefix}
              <span dir="auto">{preview}</span>
            </span>
            {unread && (
              <Badge variant="info" className="min-w-5 rounded-full px-1.5">
                {conversation.unreadCount}
                <span className="sr-only">
                  {fmt(t.inbox.unread, { n: conversation.unreadCount })}
                </span>
              </Badge>
            )}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5">
            <span className="sr-only">{channelLabel(t, conversation.channelType)}</span>
            {conversation.pauseKind === 'timed' ? (
              <Badge variant="info">
                <PauseCircleIcon aria-hidden="true" />
                {t.inbox.pausedListHint}
              </Badge>
            ) : human ? (
              <Badge variant="warning">
                <UserRoundIcon aria-hidden="true" />
                {t.inbox.handedOverListHint}
              </Badge>
            ) : (
              <Badge variant="success">
                <BotIcon aria-hidden="true" />
                {t.inbox.modeAi}
              </Badge>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

export function ConversationList({
  conversations,
  selectedId,
  onSelect,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  conversations: readonly InboxConversation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <ul aria-label={t.inbox.title}>
        {conversations.map((c) => (
          <ConversationRow
            key={c.id}
            conversation={c}
            selected={c.id === selectedId}
            onSelect={onSelect}
          />
        ))}
      </ul>
      {hasMore && (
        <div className="p-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={onLoadMore}
            disabled={loadingMore}
          >
            {loadingMore && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {t.common.loadMore}
          </Button>
        </div>
      )}
    </div>
  );
}
