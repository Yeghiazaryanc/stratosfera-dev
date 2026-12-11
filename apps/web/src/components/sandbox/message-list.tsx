'use client';

import type { MessageDto } from '@stratosfera/shared';
import { BotIcon, ImageIcon, MoonIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { formatTime } from '@/lib/format';
import { cn } from '@/lib/utils';

function Bubble({
  message,
  pending = false,
}: {
  message: Pick<MessageDto, 'senderType' | 'body' | 'contentType' | 'isAfterHours' | 'createdAt'>;
  pending?: boolean;
}) {
  if (message.senderType === 'SYSTEM') {
    return (
      <li className="mx-auto max-w-[85%] rounded-md bg-destructive/10 px-3 py-1.5 text-center text-xs text-destructive">
        {message.body}
      </li>
    );
  }
  const fromCustomer = message.senderType === 'CUSTOMER';
  return (
    <li className={cn('flex gap-2', fromCustomer ? 'justify-end' : 'justify-start')}>
      {!fromCustomer && (
        <span
          className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <BotIcon className="size-4" />
        </span>
      )}
      <div
        className={cn(
          'max-w-[80%] rounded-2xl px-3.5 py-2 text-sm shadow-xs',
          fromCustomer
            ? 'rounded-br-sm bg-primary text-primary-foreground'
            : 'rounded-bl-sm bg-muted',
          pending && 'opacity-60',
        )}
      >
        <span className="sr-only">{fromCustomer ? 'Customer: ' : 'AI: '}</span>
        {message.contentType !== 'TEXT' && (
          <span className="mb-1 flex items-center gap-1 text-xs opacity-80">
            <ImageIcon className="size-3" aria-hidden="true" /> {message.contentType.toLowerCase()}
          </span>
        )}
        <p className="whitespace-pre-wrap break-words">{message.body}</p>
        <p
          className={cn(
            'mt-1 flex items-center justify-end gap-1 text-[10px]',
            fromCustomer ? 'text-primary-foreground/70' : 'text-muted-foreground',
          )}
        >
          {fromCustomer && message.isAfterHours && (
            <span className="flex items-center gap-0.5" title="Sent after business hours">
              <MoonIcon className="size-3" aria-hidden="true" /> after hours ·
            </span>
          )}
          {pending ? 'sending…' : formatTime(message.createdAt)}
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
  const endRef = useRef<HTMLDivElement>(null);
  const count = messages.length + (pending === null ? 0 : 1);

  // DOM side effect only (not data fetching): keep the newest message in view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [count]);

  return (
    <div className="h-full overflow-y-auto px-4 py-4">
      <ol role="log" aria-live="polite" aria-label="Conversation" className="flex flex-col gap-3">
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
              }}
            />
            <li
              className="flex items-center gap-2 text-xs text-muted-foreground"
              aria-label="AI is typing"
            >
              <span
                className="flex size-7 items-center justify-center rounded-full bg-primary/10 text-primary"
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
      <div ref={endRef} />
    </div>
  );
}
