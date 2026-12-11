'use client';

import { SANDBOX_MESSAGE_MAX_LENGTH } from '@stratosfera/shared';
import { Loader2Icon, SendIcon } from 'lucide-react';
import { type KeyboardEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export function ChatComposer({
  disabled,
  pending,
  onSend,
}: {
  disabled: boolean;
  pending: boolean;
  /** Resolves true when the message was accepted (input is then cleared). */
  onSend: (body: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState('');
  const trimmed = value.trim();
  const canSend = !disabled && !pending && trimmed.length > 0;

  const submit = async () => {
    if (!canSend) return;
    if (await onSend(trimmed)) setValue('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts a newline; ignore IME composition.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <form
      className="flex items-end gap-2 border-t p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor="sandbox-input" className="sr-only">
        Message as a customer
      </label>
      <Textarea
        id="sandbox-input"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
        }}
        onKeyDown={onKeyDown}
        placeholder="Type as a customer… (Enter to send, Shift+Enter for a new line)"
        maxLength={SANDBOX_MESSAGE_MAX_LENGTH}
        rows={1}
        disabled={disabled || pending}
        className="max-h-40 min-h-10 resize-none"
      />
      <Button type="submit" size="icon" disabled={!canSend} aria-label="Send message">
        {pending ? (
          <Loader2Icon className="animate-spin" aria-hidden="true" />
        ) : (
          <SendIcon aria-hidden="true" />
        )}
      </Button>
    </form>
  );
}
