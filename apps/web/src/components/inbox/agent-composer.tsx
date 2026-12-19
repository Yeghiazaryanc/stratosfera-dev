'use client';

import { AGENT_MESSAGE_MAX_LENGTH } from '@stratosfera/shared';
import { Loader2Icon, SendIcon } from 'lucide-react';
import { type KeyboardEvent, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const COUNTER_THRESHOLD = 200;

export function AgentComposer({
  mode,
  canReplyFreeform,
  sending,
  onSend,
}: {
  mode: 'AI' | 'HUMAN';
  canReplyFreeform: boolean;
  sending: boolean;
  /** `ok` when the reply was delivered (the draft is then cleared). */
  onSend: (body: string) => Promise<{ ok: true } | { ok: false; error: unknown }>;
}) {
  const { t } = useI18n();
  const ids = useId();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const trimmed = value.trim();
  const remaining = AGENT_MESSAGE_MAX_LENGTH - value.length;
  const canSend = canReplyFreeform && !sending && trimmed !== '' && remaining >= 0;

  const submit = async () => {
    if (!canSend) return;
    setError(null);
    const result = await onSend(trimmed);
    if (result.ok) {
      setValue('');
      return;
    }
    setError(
      isApiError(result.error) && result.error.code === 'CONFLICT'
        ? result.error.message
        : `${t.inbox.sendFailed}: ${errorMessage(result.error)}`,
    );
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;

  return (
    <form
      className="flex max-w-full min-w-0 flex-col gap-2 border-t bg-card px-2.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {!canReplyFreeform && (
        <p
          role="status"
          className="rounded-md bg-warning-soft px-2.5 py-1.5 text-xs text-warning-soft-foreground"
        >
          {t.inbox.windowClosed}
        </p>
      )}
      {canReplyFreeform && mode === 'AI' && (
        <p className="text-xs text-muted-foreground">{t.inbox.takeoverHint}</p>
      )}
      {error !== null && (
        <p
          id={errorId}
          role="alert"
          className="rounded-md bg-danger-soft px-2.5 py-1.5 text-xs text-danger-soft-foreground"
        >
          {error}
        </p>
      )}
      <div className="flex min-w-0 items-end gap-2">
        <label htmlFor={`${ids}-input`} className="sr-only">
          {t.inbox.composerLabel}
        </label>
        <Textarea
          dir="auto"
          id={`${ids}-input`}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error !== null) setError(null);
          }}
          onKeyDown={onKeyDown}
          placeholder={t.inbox.composerPlaceholder}
          rows={2}
          maxLength={AGENT_MESSAGE_MAX_LENGTH}
          disabled={!canReplyFreeform || sending}
          aria-describedby={error === null ? hintId : `${hintId} ${errorId}`}
          aria-invalid={error !== null}
          className="max-h-40 min-h-11 min-w-0 flex-1 resize-none"
        />
        <Button
          type="submit"
          disabled={!canSend}
          className="min-h-11 shrink-0"
          aria-label={t.inbox.send}
        >
          {sending ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : (
            <SendIcon aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{sending ? t.inbox.sending : t.inbox.send}</span>
        </Button>
      </div>
      <p id={hintId} className="flex justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="hidden sm:inline">{t.inbox.sendHint}</span>
        {remaining <= COUNTER_THRESHOLD && (
          <span className="ml-auto">{fmt(t.inbox.charactersLeft, { n: remaining })}</span>
        )}
      </p>
    </form>
  );
}
