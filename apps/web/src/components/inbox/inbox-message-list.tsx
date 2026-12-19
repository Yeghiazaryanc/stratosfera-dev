'use client';

import type { InboxMessage } from '@stratosfera/shared';
import {
  AlertCircleIcon,
  AudioLinesIcon,
  BotIcon,
  ImageIcon,
  Loader2Icon,
  UserRoundIcon,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';
import { formatTime } from '@/lib/i18n/date-format';

function Media({ message }: { message: InboxMessage }) {
  const { t } = useI18n();
  const { media } = message;
  if (media === null) {
    if (message.contentType === 'TEXT') return null;
    return (
      <span className="mb-1 flex items-center gap-1 text-xs opacity-80">
        {message.contentType === 'AUDIO' ? (
          <AudioLinesIcon className="size-3" aria-hidden="true" />
        ) : (
          <ImageIcon className="size-3" aria-hidden="true" />
        )}
        {message.contentType === 'AUDIO' ? t.inbox.voiceNote : t.inbox.photo}
      </span>
    );
  }
  if (media.kind === 'IMAGE') {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- authenticated API path; next/image would proxy it without cookies
      <img
        src={media.url}
        alt={t.inbox.imageAlt}
        loading="lazy"
        decoding="async"
        className="mb-1 block h-auto max-h-64 w-auto max-w-full rounded-lg border object-contain"
      />
    );
  }
  const label = message.isVoiceReply ? t.inbox.voiceReply : t.inbox.voiceNote;
  return (
    <div className="mb-1 w-full max-w-full min-w-0 space-y-1">
      <span className="flex min-w-0 items-center gap-1 text-xs opacity-80">
        <AudioLinesIcon className="size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </span>
      <audio
        controls
        preload="metadata"
        src={media.url}
        aria-label={label}
        className="block h-10 w-full max-w-full min-w-0"
      />
    </div>
  );
}

function Bubble({ message }: { message: InboxMessage }) {
  const { t, locale } = useI18n();
  if (message.senderType === 'SYSTEM') {
    return (
      <li className="mx-auto max-w-[85%] rounded-md bg-danger-soft px-3 py-1.5 text-center text-xs break-words text-danger-soft-foreground">
        <span className="sr-only">{t.inbox.system}: </span>
        {message.body}
      </li>
    );
  }
  const fromCustomer = message.senderType === 'CUSTOMER';
  const fromAi = message.senderType === 'AI';
  const understood = fromCustomer ? (message.media?.transcript ?? null) : null;
  const author = fromCustomer
    ? t.inbox.customer
    : fromAi
      ? t.inbox.ai
      : (message.senderName ?? t.inbox.team);
  return (
    <li className={cn('flex w-full min-w-0 gap-2', fromCustomer ? 'justify-start' : 'justify-end')}>
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-2xl border px-3.5 py-2 text-sm break-words shadow-xs md:max-w-[70%]',
          message.media?.kind === 'AUDIO' && 'w-full sm:w-80',
          fromCustomer
            ? 'rounded-bl-sm border-border bg-card text-card-foreground'
            : fromAi
              ? 'rounded-br-sm border-bubble-ai-border bg-bubble-ai text-bubble-ai-foreground'
              : 'rounded-br-sm border-transparent bg-bubble-customer text-bubble-customer-foreground',
        )}
      >
        {!fromCustomer && (
          <span className="mb-0.5 flex items-center gap-1 text-[11px] font-medium opacity-80">
            {fromAi ? (
              <BotIcon className="size-3" aria-hidden="true" />
            ) : (
              <UserRoundIcon className="size-3" aria-hidden="true" />
            )}
            {author}
          </span>
        )}
        {fromCustomer && <span className="sr-only">{author}: </span>}
        <Media message={message} />
        {message.body !== '' && (
          <p
            dir="auto"
            className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          >
            {message.body}
          </p>
        )}
        {understood !== null && (
          <p className="mt-1 min-w-0 border-t border-current/15 pt-1 text-xs break-words italic opacity-80 [overflow-wrap:anywhere]"
          >
            {message.media?.kind === 'AUDIO' ? t.inbox.transcript : t.inbox.vision}:{' '}
            <span dir="auto">{understood}</span>
          </p>
        )}
        <p className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-1 text-[10px] opacity-70">
          {message.deliveryStatus === 'FAILED' && (
            <span className="flex items-center gap-0.5 font-medium text-destructive">
              <AlertCircleIcon className="size-3" aria-hidden="true" />
              {t.inbox.deliveryFailed} ·
            </span>
          )}
          {message.deliveryStatus === 'QUEUED' && <span>{t.inbox.deliveryQueued} ·</span>}
          <time dateTime={message.createdAt}>{formatTime(locale, message.createdAt)}</time>
        </p>
      </div>
    </li>
  );
}

export function InboxMessageList({
  messages,
  hasOlder,
  loadingOlder,
  onLoadOlder,
}: {
  messages: readonly InboxMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const newestId = messages.at(-1)?.id ?? null;

  // DOM side effect only: keep the newest message in view when one arrives
  // (loading older pages changes the first id, not the newest).
  useEffect(() => {
    const el = scrollRef.current;
    if (el !== null && newestId !== null) el.scrollTo({ top: el.scrollHeight });
  }, [newestId]);

  return (
    <div
      ref={scrollRef}
      className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/30 px-3 py-4 md:px-5"
    >
      {hasOlder && (
        <div className="mb-3 flex justify-center">
          <Button variant="outline" size="sm" onClick={onLoadOlder} disabled={loadingOlder}>
            {loadingOlder && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {t.inbox.loadOlder}
          </Button>
        </div>
      )}
      <ol
        role="log"
        aria-live="polite"
        aria-label={t.inbox.conversation}
        className="flex min-w-0 flex-col gap-3"
      >
        {messages.map((m) => (
          <Bubble key={m.id} message={m} />
        ))}
      </ol>
    </div>
  );
}
