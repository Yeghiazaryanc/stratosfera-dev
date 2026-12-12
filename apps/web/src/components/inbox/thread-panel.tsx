'use client';

import { ArrowLeftIcon, BotIcon, Loader2Icon, UserRoundIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  flattenMessages,
  useInboxConversation,
  useInboxMessages,
  useSendAgentMessage,
  useSetConversationMode,
} from '@/hooks/use-inbox';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { AgentComposer } from './agent-composer';
import { ChannelIcon } from './channel-icon';
import { InboxMessageList } from './inbox-message-list';
import { channelLabel, contactName, handoffReasonLabel } from './inbox-labels';

function ThreadSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4" aria-busy="true">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-16 w-2/3" />
      <Skeleton className="ml-auto h-16 w-2/3" />
      <Skeleton className="h-12 w-1/2" />
    </div>
  );
}

export function ThreadPanel({
  conversationId,
  onBack,
}: {
  conversationId: string;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const conversation = useInboxConversation(conversationId);
  const messages = useInboxMessages(conversationId);
  const setMode = useSetConversationMode(conversationId);
  const send = useSendAgentMessage(conversationId);

  if (conversation.isPending || messages.isPending) return <ThreadSkeleton />;
  if (conversation.isError || messages.isError) {
    return (
      <div className="p-4">
        <ErrorState
          error={conversation.error ?? messages.error}
          title={t.inbox.threadError}
          retrying={conversation.isFetching || messages.isFetching}
          onRetry={() => {
            void conversation.refetch();
            void messages.refetch();
          }}
        />
      </div>
    );
  }

  const conv = conversation.data;
  const human = conv.mode === 'HUMAN';
  const name = contactName(t, conv.contact);
  const subtitle = conv.contact.phone ?? channelLabel(t, conv.channelType);

  const toggleMode = () => {
    const next = human ? 'AI' : 'HUMAN';
    setMode.mutate(next, {
      onSuccess: () => {
        toast.success(next === 'HUMAN' ? t.inbox.tookOver : t.inbox.returnedToAi);
      },
      onError: (err) => {
        toast.error(t.inbox.modeError, { description: errorMessage(err) });
      },
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex min-w-0 flex-wrap items-center gap-2 border-b bg-card px-2 py-2 md:px-4">
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={onBack}
          aria-label={t.inbox.back}
        >
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1 basis-40">
          <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
            <ChannelIcon channel={conv.channelType} />
            <span className="sr-only">{channelLabel(t, conv.channelType)}: </span>
            <span className="truncate">{name}</span>
          </h2>
          <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {human ? (
            <Badge variant="warning" title={handoffReasonLabel(t, conv.handoffReason)}>
              <UserRoundIcon aria-hidden="true" />
              <span className="max-w-48 truncate">{handoffReasonLabel(t, conv.handoffReason)}</span>
            </Badge>
          ) : (
            <Badge variant="success">
              <BotIcon aria-hidden="true" />
              {t.inbox.aiActive}
            </Badge>
          )}
          <Button
            variant={human ? 'outline' : 'default'}
            size="sm"
            onClick={toggleMode}
            disabled={setMode.isPending}
            className="min-h-9"
          >
            {setMode.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {human ? t.inbox.returnToAi : t.inbox.takeOver}
          </Button>
        </div>
      </header>
      <InboxMessageList
        messages={flattenMessages(messages.data)}
        hasOlder={messages.hasNextPage}
        loadingOlder={messages.isFetchingNextPage}
        onLoadOlder={() => {
          void messages.fetchNextPage();
        }}
      />
      <AgentComposer
        mode={conv.mode}
        canReplyFreeform={conv.canReplyFreeform}
        sending={send.isPending}
        onSend={async (body) => {
          try {
            await send.mutateAsync(body);
            return { ok: true };
          } catch (error: unknown) {
            return { ok: false, error };
          }
        }}
      />
    </div>
  );
}
