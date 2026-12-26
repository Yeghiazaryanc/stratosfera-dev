'use client';

import type { MessageContentType, Telemetry } from '@stratosfera/shared';
import { BotIcon, FlaskConicalIcon, Loader2Icon, RotateCcwIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useCreateConversation,
  useDeleteConversation,
  useSandboxConversations,
  useSandboxMessages,
  useSendSandboxMedia,
  useSendSandboxMessage,
} from '@/hooks/use-sandbox';
import { useAiConfig } from '@/hooks/use-ai-config';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';
import { ChatComposer, type ComposerMedia } from './chat-composer';
import { MessageList } from './message-list';
import { SAMPLE_PROMPTS } from './sample-prompts';
import { describeTurnFailure } from './turn-failure';

export function BotOnlineBadge() {
  const { t } = useI18n();
  return (
    <Badge variant="success" className="gap-1.5">
      <span className="relative flex size-2" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-success" />
      </span>
      {t.sandbox.botOnline}
    </Badge>
  );
}

/**
 * Self-contained live sandbox chat (session selection, history, sample prompts,
 * composer). Used full-height on /sandbox and as a bounded card on /dashboard.
 * The card always fills its parent: the parent decides the height.
 */
export function LiveChatPanel({
  className,
  onTelemetry,
  headerActions,
  footer,
}: {
  className?: string;
  /** Called with each AI reply's telemetry (null after a session reset). */
  onTelemetry?: (telemetry: Telemetry | null) => void;
  /** Extra controls rendered before the "New session" button. */
  headerActions?: ReactNode;
  /** Optional row rendered under the composer (e.g. a link to the full sandbox). */
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const conversations = useSandboxConversations();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Derived, not synced via effects: explicit selection wins, else most recent session.
  const activeId = selectedId ?? conversations.data?.items[0]?.id ?? null;
  const messages = useSandboxMessages(activeId);
  const send = useSendSandboxMessage(activeId);
  const sendMedia = useSendSandboxMedia(activeId);
  const aiConfig = useAiConfig();
  const mediaEnabled = aiConfig.data?.config.visionEnabled ?? null;
  const turnPending = send.isPending || sendMedia.isPending;
  const create = useCreateConversation();
  const remove = useDeleteConversation();
  const resetting = create.isPending || remove.isPending;

  const startNewSession = async () => {
    if (resetting) return;
    try {
      if (activeId !== null) await remove.mutateAsync(activeId);
      const conversation = await create.mutateAsync();
      setSelectedId(conversation.id);
      onTelemetry?.(null);
    } catch (err: unknown) {
      toast.error(t.sandbox.newSessionFailed, { description: errorMessage(err) });
    }
  };

  const showFailure = (err: unknown, retry?: () => void) => {
    const { title, action } = describeTurnFailure(err);
    const button =
      action === 'billing'
        ? {
            label: t.sandbox.openBilling,
            onClick: () => {
              router.push('/billing');
            },
          }
        : retry === undefined
          ? undefined
          : { label: t.common.retry, onClick: retry };
    toast.error(t.sandbox[title], {
      description: errorMessage(err),
      ...(button !== undefined && { action: button }),
    });
  };

  /** Photo / voice note turn; the attachment stays in the composer on failure. */
  const sendMediaMessage = async (media: ComposerMedia) => {
    if (turnPending || activeId === null) return false;
    try {
      const result = await sendMedia.mutateAsync(media);
      onTelemetry?.(result.telemetry);
      return true;
    } catch (err: unknown) {
      showFailure(err);
      return false;
    }
  };

  const sendMessage = async (body: string, contentType: MessageContentType = 'TEXT') => {
    if (turnPending || activeId === null) return false;
    try {
      const result = await send.mutateAsync({ body, contentType });
      onTelemetry?.(result.telemetry);
      return true;
    } catch (err: unknown) {
      showFailure(err, () => void sendMessage(body, contentType));
      return false;
    }
  };

  const pending = send.isPending
    ? send.variables
    : sendMedia.isPending
      ? { body: sendMedia.variables.caption, contentType: sendMedia.variables.kind }
      : null;
  const noSession = conversations.isSuccess && activeId === null;
  const chatReady = activeId !== null && messages.isSuccess;

  let body: ReactNode;
  if (conversations.isPending || (activeId !== null && messages.isPending)) {
    body = (
      <div className="space-y-3 p-4" aria-busy="true">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="ml-auto h-10 w-1/2" />
        <Skeleton className="h-10 w-3/5" />
      </div>
    );
  } else if (conversations.isError) {
    body = (
      <div className="p-4">
        <ErrorState
          error={conversations.error}
          onRetry={() => void conversations.refetch()}
          retrying={conversations.isFetching}
        />
      </div>
    );
  } else if (noSession) {
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <FlaskConicalIcon className="size-8 text-muted-foreground" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-medium">{t.sandbox.emptyTitle}</p>
          <p className="text-sm text-muted-foreground">{t.sandbox.emptyDescription}</p>
        </div>
        <Button onClick={() => void startNewSession()} disabled={resetting}>
          {resetting && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {t.sandbox.startSession}
        </Button>
      </div>
    );
  } else if (messages.isError) {
    body = (
      <div className="p-4">
        <ErrorState
          error={messages.error}
          onRetry={() => void messages.refetch()}
          retrying={messages.isFetching}
          title={t.sandbox.messagesError}
        />
      </div>
    );
  } else if (messages.data?.length === 0 && pending === null) {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t.sandbox.sayHello}
      </div>
    );
  } else {
    body = <MessageList messages={messages.data ?? []} pending={pending} />;
  }

  return (
    <Card
      className={cn(
        'flex h-full max-w-full min-w-0 flex-col gap-0 overflow-hidden overflow-x-hidden py-0',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2 md:px-4">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
          aria-hidden="true"
        >
          <BotIcon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{t.sandbox.aiAdministrator}</p>
          <BotOnlineBadge />
        </div>
        {headerActions}
        <Button
          variant="outline"
          size="sm"
          className="min-h-11 md:min-h-8"
          onClick={() => void startNewSession()}
          disabled={resetting || conversations.isPending}
        >
          {resetting ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcwIcon aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{t.sandbox.newSession}</span>
          <span className="sr-only sm:hidden">{t.sandbox.newSession}</span>
        </Button>
      </div>

      <div className="min-h-0 min-w-0 flex-1">{body}</div>

      <section
        aria-label={t.sandbox.samplePrompts}
        className="max-w-full min-w-0 overflow-hidden border-t"
      >
        <div className="flex max-w-full min-w-0 touch-pan-x snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-3 py-2 [scrollbar-width:none] md:px-4">
          {SAMPLE_PROMPTS.map((p) => (
            <Button
              key={`${p.label}-${p.body}`}
              variant="outline"
              size="sm"
              className="max-w-[16rem] shrink-0 snap-start"
              disabled={!chatReady || turnPending}
              onClick={() => void sendMessage(p.body, p.contentType)}
              title={p.body}
            >
              <Badge variant="secondary" className="shrink-0">
                {p.label}
              </Badge>
              <span className="truncate">{p.body}</span>
            </Button>
          ))}
        </div>
      </section>

      <ChatComposer
        disabled={!chatReady}
        pending={turnPending}
        onSend={(text) => sendMessage(text)}
        onSendMedia={sendMediaMessage}
        mediaEnabled={mediaEnabled}
      />
      {footer}
    </Card>
  );
}
