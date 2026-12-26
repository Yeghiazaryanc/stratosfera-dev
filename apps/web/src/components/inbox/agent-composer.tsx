'use client';

import { AGENT_MESSAGE_MAX_LENGTH } from '@stratosfera/shared';
import { Loader2Icon, SendIcon } from 'lucide-react';
import { type KeyboardEvent, useId } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import type { ReplyDraft } from '@/lib/reply-drafts';

const COUNTER_THRESHOLD = 200;

export function AgentComposer({
  mode,
  canReplyFreeform,
  draft,
  onTextChange,
  onSend,
}: {
  mode: 'AI' | 'HUMAN';
  canReplyFreeform: boolean;
  /** Owned by the inbox (`useReplyDrafts`), so it survives this component. */
  draft: ReplyDraft;
  onTextChange: (text: string) => void;
  /** Ignores a second call while the first one is still sending. */
  onSend: () => void;
}) {
  const { t } = useI18n();
  const ids = useId();
  const { text: value, sending, notice } = draft;
  const unconfirmed = notice?.kind === 'unconfirmed';
  const error =
    notice?.kind !== 'failed'
      ? null
      : isApiError(notice.error) && notice.error.code === 'CONFLICT'
        ? notice.error.message
        : `${t.inbox.sendFailed}: ${errorMessage(notice.error)}`;
  const remaining = AGENT_MESSAGE_MAX_LENGTH - value.length;
  const canSend = canReplyFreeform && !sending && value.trim() !== '' && remaining >= 0;

  const submit = () => {
    if (canSend) onSend();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;

  return (
    <form
      className="flex max-w-full min-w-0 flex-col gap-2 border-t bg-card px-2.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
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
      {unconfirmed && (
        <p
          role="alert"
          className="rounded-md bg-warning-soft px-2.5 py-1.5 text-xs text-warning-soft-foreground"
        >
          {t.inbox.sendUnconfirmed}
        </p>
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
            onTextChange(e.target.value);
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
