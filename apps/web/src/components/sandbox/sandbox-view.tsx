'use client';

import type { MessageContentType, Telemetry } from '@stratosfera/shared';
import {
  BotIcon,
  FlaskConicalIcon,
  Loader2Icon,
  PanelRightIcon,
  RotateCcwIcon,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useCreateConversation,
  useDeleteConversation,
  useSandboxConversations,
  useSandboxMessages,
  useSendSandboxMessage,
} from '@/hooks/use-sandbox';
import { errorMessage, isApiError } from '@/lib/api-client';
import { ChatComposer } from './chat-composer';
import { MessageList } from './message-list';
import { SAMPLE_PROMPTS } from './sample-prompts';
import { TelemetryInspector } from './telemetry-inspector';

const DESCRIPTION =
  'Chat as a customer to see exactly how your AI administrator replies — using your real catalog, hours and knowledge base. Sandbox chats never reach your inbox or analytics.';

function BotOnlineBadge() {
  return (
    <Badge variant="success" className="gap-1.5">
      <span className="relative flex size-2" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-success" />
      </span>
      Bot Online
    </Badge>
  );
}

/** Padded wrapper for the non-chat states (the chat itself is full-bleed on mobile). */
function Padded({ children }: { children: ReactNode }) {
  return <div className="space-y-6 px-4 py-6 md:px-0 md:py-2">{children}</div>;
}

export function SandboxView() {
  const conversations = useSandboxConversations();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);

  // Derived, not synced via effects: explicit selection wins, else most recent session.
  const activeId = selectedId ?? conversations.data?.items[0]?.id ?? null;
  const messages = useSandboxMessages(activeId);
  const send = useSendSandboxMessage(activeId);
  const create = useCreateConversation();
  const remove = useDeleteConversation();
  const resetting = create.isPending || remove.isPending;

  const startNewSession = async () => {
    if (resetting) return;
    try {
      if (activeId !== null) await remove.mutateAsync(activeId);
      const conversation = await create.mutateAsync();
      setSelectedId(conversation.id);
      setTelemetry(null);
    } catch (err: unknown) {
      toast.error('Could not start a new session', { description: errorMessage(err) });
    }
  };

  const sendMessage = async (body: string, contentType: MessageContentType = 'TEXT') => {
    if (send.isPending || activeId === null) return false;
    try {
      const result = await send.mutateAsync({ body, contentType });
      setTelemetry(result.telemetry);
      return true;
    } catch (err: unknown) {
      const title =
        isApiError(err) && err.code === 'TOKEN_BUDGET_EXCEEDED'
          ? 'Monthly token budget reached'
          : isApiError(err) && err.code === 'RATE_LIMITED'
            ? 'Slow down a little'
            : 'The AI could not reply';
      toast.error(title, {
        description: errorMessage(err),
        action: { label: 'Retry', onClick: () => void sendMessage(body, contentType) },
      });
      return false;
    }
  };

  const newSessionButton = (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void startNewSession()}
      disabled={resetting || conversations.isPending}
    >
      {resetting ? (
        <Loader2Icon className="animate-spin" aria-hidden="true" />
      ) : (
        <RotateCcwIcon aria-hidden="true" />
      )}
      <span className="hidden sm:inline">New session</span>
      <span className="sr-only sm:hidden">New session</span>
    </Button>
  );

  if (conversations.isPending) {
    return (
      <Padded>
        <PageHeader title="Live Test Chat" description={DESCRIPTION} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]" aria-busy="true">
          <Skeleton className="h-[60dvh] w-full rounded-xl" />
          <Skeleton className="hidden h-80 w-full rounded-xl lg:block" />
        </div>
      </Padded>
    );
  }

  if (conversations.isError) {
    return (
      <Padded>
        <PageHeader title="Live Test Chat" description={DESCRIPTION} />
        <ErrorState
          error={conversations.error}
          onRetry={() => void conversations.refetch()}
          retrying={conversations.isFetching}
        />
      </Padded>
    );
  }

  if (activeId === null) {
    return (
      <Padded>
        <PageHeader title="Live Test Chat" description={DESCRIPTION} />
        <EmptyState
          icon={<FlaskConicalIcon className="size-8" />}
          title="No test sessions yet"
          description="Start a session and ask about prices, parking or coloring prep in Armenian, Russian or English."
          action={
            <Button onClick={() => void startNewSession()} disabled={resetting}>
              {resetting && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              Start test session
            </Button>
          }
        />
      </Padded>
    );
  }

  const pending = send.isPending ? send.variables : null;
  const citationCount = telemetry?.citations.length ?? 0;

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] max-w-full min-w-0 flex-col gap-3 overflow-x-hidden md:h-[calc(100dvh-3.5rem-2rem)]">
      <div className="hidden items-end justify-between gap-4 md:flex">
        <PageHeader title="Live Test Chat" description={DESCRIPTION} />
      </div>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-h-0 max-w-full min-w-0 gap-0 overflow-hidden overflow-x-hidden rounded-none border-x-0 border-t-0 py-0 shadow-none md:rounded-xl md:border md:shadow-sm">
          <div className="flex items-center gap-2 border-b px-3 py-2 md:px-4">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
              aria-hidden="true"
            >
              <BotIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">AI Administrator</p>
              <BotOnlineBadge />
            </div>
            <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="relative lg:hidden"
                  aria-label={`Open AI inspector (${String(citationCount)} citations)`}
                >
                  <PanelRightIcon aria-hidden="true" />
                  <span className="hidden sm:inline">Inspector</span>
                  {citationCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] leading-5 font-semibold text-primary-foreground">
                      {citationCount}
                    </span>
                  )}
                </Button>
              </SheetTrigger>
              <SheetContent side="right">
                <SheetHeader className="border-b">
                  <SheetTitle>AI Telemetry & Citations</SheetTitle>
                  <SheetDescription>Metrics and sources for the last AI reply.</SheetDescription>
                </SheetHeader>
                <TelemetryInspector telemetry={telemetry} embedded />
              </SheetContent>
            </Sheet>
            {newSessionButton}
          </div>

          <div className="min-h-0 min-w-0 flex-1">
            {messages.isPending ? (
              <div className="space-y-3 p-4" aria-busy="true">
                <Skeleton className="h-10 w-2/3" />
                <Skeleton className="ml-auto h-10 w-1/2" />
              </div>
            ) : messages.isError ? (
              <div className="p-4">
                <ErrorState
                  error={messages.error}
                  onRetry={() => void messages.refetch()}
                  retrying={messages.isFetching}
                  title="Could not load messages"
                />
              </div>
            ) : messages.data.length === 0 && pending === null ? (
              <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
                Say hello, or pick a sample prompt below.
              </div>
            ) : (
              <MessageList messages={messages.data} pending={pending} />
            )}
          </div>

          <section
            aria-label="Quick sample prompts"
            className="max-w-full min-w-0 overflow-hidden border-t"
          >
            <div className="flex max-w-full min-w-0 touch-pan-x snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-3 py-2 [scrollbar-width:none] md:px-4">
              {SAMPLE_PROMPTS.map((p) => (
                <Button
                  key={`${p.label}-${p.body}`}
                  variant="outline"
                  size="sm"
                  className="max-w-[16rem] shrink-0 snap-start"
                  disabled={send.isPending || messages.isPending}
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
            disabled={messages.isPending || messages.isError}
            pending={send.isPending}
            onSend={(body) => sendMessage(body)}
          />
        </Card>

        <aside className="hidden min-h-0 overflow-y-auto lg:block" aria-label="AI inspector">
          <TelemetryInspector telemetry={telemetry} />
        </aside>
      </div>
    </div>
  );
}
