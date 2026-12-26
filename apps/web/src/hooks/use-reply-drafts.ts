'use client';

import { useRef, useState } from 'react';
import { nextSendAttempt } from '@/lib/agent-send-key';
import {
  EMPTY_DRAFT,
  type ReplyDraft,
  type ReplyDrafts,
  settled,
  typed,
  updateDraft,
} from '@/lib/reply-drafts';
import { useSendAgentMessage } from './use-inbox';

/**
 * Agent reply drafts of every conversation. Owned by the inbox, not by the open
 * thread: switching chats keeps the text and its key, and a send that finishes
 * later settles the conversation it was started in.
 */
export function useReplyDrafts() {
  const [drafts, setDrafts] = useState<ReplyDrafts>(() => new Map());
  // A second Enter can arrive before `sending` is rendered.
  const inFlight = useRef(new Set<string>());
  const { mutateAsync } = useSendAgentMessage();

  const update = (conversationId: string, patch: Partial<ReplyDraft>) => {
    setDrafts((current) => updateDraft(current, conversationId, patch));
  };
  const draftOf = (conversationId: string) => drafts.get(conversationId) ?? EMPTY_DRAFT;

  return {
    draftOf,
    setText(conversationId: string, text: string) {
      update(conversationId, typed(draftOf(conversationId), text));
    },
    async send(conversationId: string) {
      const draft = draftOf(conversationId);
      const body = draft.text.trim();
      if (body === '' || draft.sending || inFlight.current.has(conversationId)) return;
      inFlight.current.add(conversationId);
      const attempt = nextSendAttempt(draft.attempt, body);
      update(conversationId, { attempt, sending: true, notice: null });
      try {
        const { message } = await mutateAsync({ conversationId, attempt });
        update(conversationId, settled(message.deliveryStatus !== 'FAILED'));
      } catch (error: unknown) {
        update(conversationId, { sending: false, notice: { kind: 'failed', error } });
      } finally {
        inFlight.current.delete(conversationId);
      }
    },
  };
}
