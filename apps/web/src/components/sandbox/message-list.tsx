'use client';

import type { MessageDto } from '@stratosfera/shared';
import { AudioLinesIcon, BotIcon, ImageIcon, MoonIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';
import { formatTime } from '@/lib/i18n/date-format';

type BubbleMessage = Pick<
  MessageDto,
  'senderType' | 'body' | 'contentType' | 'isAfterHours' | 'createdAt' | 'media' | 'isVoiceReply'
>;

/** Same-origin, cookie-authenticated media (tenant-checked by the API). */
function MediaAttachment({ message }: { message: BubbleMessage }) {
  const { t } = useI18n();
  const { media } = message;
  if (media === null) return null;
  if (media.kind === 'IMAGE') {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- authenticated API path; next/image would proxy it without cookies
      <img
        src={media.url}
        alt={t.sandbox.imageAlt}
        loading="lazy"
        decoding="async"
        className="mb-1 block h-auto max-h-56 w-auto max-w-full rounded-lg border object-contain"
      />
    );
  }
  const label = message.isVoiceReply ? t.sandbox.voiceReply : t.sandbox.voiceNote;
  return (
    <div className="mb-1 w-full max-w-full min-w-0 space-y-1">
      <span className="flex min-w-0 items-center gap-1 text-xs opacity-80">
        <AudioLinesIcon className="size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{label}</span>
      </span>
      {/* `metadata`: fetch only the header so the duration shows immediately. */}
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

function Bubble({ message, pending = false }: { message: BubbleMessage; pending?: boolean }) {
  const { t, locale } = useI18n();
  if (message.senderType === 'SYSTEM') {
    return (
      <li className="mx-auto max-w-[85%] rounded-md bg-danger-soft px-3 py-1.5 text-center text-xs break-words text-danger-soft-foreground">
        {message.body}
      </li>
    );
  }
  const fromCustomer = message.senderType === 'CUSTOMER';
  /** STT transcript / Vision summary shown under the customer's media. */
  const understood = fromCustomer ? (message.media?.transcript ?? null) : null;
  return (
    <li className={cn('flex w-full min-w-0 gap-2', fromCustomer ? 'justify-end' : 'justify-start')}>
      {!fromCustomer && (
        <span
          className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
          aria-hidden="true"
        >
          <BotIcon className="size-4" />
        </span>
      )}
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-2xl border px-3.5 py-2 text-sm break-words shadow-xs md:max-w-[75%]',
          // Native <audio> controls have a wide intrinsic size (esp. WebKit):
          // give audio bubbles a definite width so they never size to it.
          message.media?.kind === 'AUDIO' && 'w-full sm:w-80',
          fromCustomer
            ? 'rounded-br-sm border-transparent bg-bubble-customer text-bubble-customer-foreground'
            : 'rounded-bl-sm border-bubble-ai-border bg-bubble-ai text-bubble-ai-foreground',
          pending && 'opacity-60',
        )}
      >
        <span className="sr-only">
          {fromCustomer ? t.sandbox.customerPrefix : t.sandbox.aiPrefix}
        </span>
        {message.media === null && message.contentType !== 'TEXT' && (
          <span className="mb-1 flex items-center gap-1 text-xs opacity-80">
            {message.contentType === 'AUDIO' ? (
              <AudioLinesIcon className="size-3" aria-hidden="true" />
            ) : (
              <ImageIcon className="size-3" aria-hidden="true" />
            )}{' '}
            {message.contentType === 'AUDIO' ? t.sandbox.voiceNote : t.sandbox.mediaImage}
          </span>
        )}
        <MediaAttachment message={message} />
        {message.body !== '' && (
          <p
            dir="auto"
            className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          >
            {message.body}
          </p>
        )}
        {understood !== null && (
          <p className="mt-1 min-w-0 border-t border-current/15 pt-1 text-xs break-words whitespace-normal italic opacity-80 [overflow-wrap:anywhere]"
          >
            {message.media?.kind === 'AUDIO' ? t.sandbox.mediaTranscript : t.sandbox.mediaVision}:{' '}
            <span dir="auto">{understood}</span>
          </p>
        )}
        <p className="mt-1 flex min-w-0 flex-wrap items-center justify-end gap-1 text-[10px] text-muted-foreground">
          {fromCustomer && message.isAfterHours && (
            <span className="flex min-w-0 items-center gap-0.5" title={t.sandbox.afterHours}>
              <MoonIcon className="size-3" aria-hidden="true" /> {t.sandbox.afterHoursShort} ·
            </span>
          )}
          {pending ? t.sandbox.sending : formatTime(locale, message.createdAt)}
        </p>
      </div>
    </li>
  );
}

export function MessageList({
  messages,
  pending,
}: {
  messages: readonly MessageDto[];
  pending: { body: string; contentType: MessageDto['contentType'] } | null;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const count = messages.length + (pending === null ? 0 : 1);

  // DOM side effect only (not data fetching): keep the newest message in view.
  // Scrolls this list's own container — never the page — so an embedded chat
  // (e.g. on /dashboard) does not yank the window down on load.
  useEffect(() => {
    const el = scrollRef.current;
    if (el !== null) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [count]);

  return (
    <div
      ref={scrollRef}
      // `relative`: the scroller is the containing block of the bubbles'
      // absolutely positioned `sr-only` labels, so they stay clipped inside it
      // instead of extending the page height by the whole chat history.
      className="relative h-full max-w-full min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4 md:px-4"
    >
      <ol
        role="log"
        aria-live="polite"
        aria-label={t.sandbox.conversation}
        className="flex min-w-0 flex-col gap-3"
      >
        {messages.map((m) => (
          <Bubble key={m.id} message={m} />
        ))}
        {pending !== null && (
          <>
            <Bubble
              pending
              message={{
                senderType: 'CUSTOMER',
                body: pending.body,
                contentType: pending.contentType,
                isAfterHours: false,
                createdAt: new Date().toISOString(),
                media: null,
                isVoiceReply: false,
              }}
            />
            <li
              className="flex items-center gap-2 text-xs text-muted-foreground"
              aria-label={t.sandbox.typing}
            >
              <span
                className="flex size-7 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
                aria-hidden="true"
              >
                <BotIcon className="size-4" />
              </span>
              <span className="flex gap-1" aria-hidden="true">
                <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
                <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
                <span className="size-1.5 animate-bounce rounded-full bg-muted-foreground" />
              </span>
            </li>
          </>
        )}
      </ol>
    </div>
  );
}
