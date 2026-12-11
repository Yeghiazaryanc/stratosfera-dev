'use client';

import type { MessageContentType, Telemetry } from '@stratosfera/shared';
import { FlaskConicalIcon, Loader2Icon, RotateCcwIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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

export function SandboxView() {
  const conversations = useSandboxConversations();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);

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

  const header = (
    <PageHeader
      title="Live Test Chat Sandbox"
      description="Chat as a customer to see exactly how your AI administrator replies. Sandbox chats never reach your inbox or analytics."
      actions={
        <Button
          variant="outline"
          onClick={() => void startNewSession()}
          disabled={resetting || conversations.isPending}
        >
          {resetting ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcwIcon aria-hidden="true" />
          )}
          New session
        </Button>
      }
    />
  );

  if (conversations.isPending) {
    return (
      <div className="space-y-6">
        {header}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" aria-busy="true">
          <Skeleton className="h-[560px] w-full rounded-xl" />
          <Skeleton className="h-80 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (conversations.isError) {
    return (
      <div className="space-y-6">
        {header}
        <ErrorState
          error={conversations.error}
          onRetry={() => void conversations.refetch()}
          retrying={conversations.isFetching}
        />
      </div>
    );
  }

  if (activeId === null) {
    return (
      <div className="space-y-6">
        {header}
        <EmptyState
          icon={<FlaskConicalIcon className="size-8" />}
          title="No test sessions yet"
          description="Start a session and try asking about prices in Armenian, Russian or English."
          action={
            <Button onClick={() => void startNewSession()} disabled={resetting}>
              {resetting && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              Start test session
            </Button>
          }
        />
      </div>
    );
  }

  const pending = send.isPending ? send.variables : null;

  return (
    <div className="space-y-6">
      {header}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-4">
          <Card className="h-[560px] gap-0 overflow-hidden py-0">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <p className="text-sm font-medium">Test customer</p>
              <Badge variant="outline">Sandbox</Badge>
            </div>
            <div className="min-h-0 flex-1">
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
            <ChatComposer
              disabled={messages.isPending || messages.isError}
              pending={send.isPending}
              onSend={(body) => sendMessage(body)}
            />
          </Card>

          <section aria-labelledby="samples-heading" className="space-y-2">
            <h2 id="samples-heading" className="text-sm font-medium text-muted-foreground">
              Quick sample prompts
            </h2>
            <div className="flex flex-wrap gap-2">
              {SAMPLE_PROMPTS.map((p) => (
                <Button
                  key={`${p.label}-${p.body}`}
                  variant="outline"
                  size="sm"
                  className="h-auto max-w-full py-1.5 text-left whitespace-normal"
                  disabled={send.isPending || messages.isPending}
                  onClick={() => void sendMessage(p.body, p.contentType)}
                >
                  <Badge variant="secondary" className="shrink-0">
                    {p.label}
                  </Badge>
                  <span className="truncate">{p.body}</span>
                </Button>
              ))}
            </div>
          </section>
        </div>

        <aside className="space-y-4">
          <TelemetryInspector telemetry={telemetry} />
        </aside>
      </div>
    </div>
  );
}
