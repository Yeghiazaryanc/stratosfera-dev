'use client';

import { InboxIcon, MessagesSquareIcon, SearchIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { type InboxFilter, useInboxConversations } from '@/hooks/use-inbox';
import { useReplyDrafts } from '@/hooks/use-reply-drafts';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';
import { ConversationList } from './conversation-list';
import { ThreadPanel } from './thread-panel';

const SEARCH_DEBOUNCE_MS = 300;

type ModeFilter = InboxFilter['mode'];
type ChannelFilter = InboxFilter['channel'];

function isModeFilter(value: string): value is ModeFilter {
  return value === 'ALL' || value === 'AI' || value === 'HUMAN';
}

function isChannelFilter(value: string): value is ChannelFilter {
  return value === 'ALL' || value === 'WHATSAPP' || value === 'INSTAGRAM';
}

/** Debounced copy of `value` (search box → query key). */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delayMs]);
  return debounced;
}

function ListSkeleton() {
  return (
    <div className="space-y-px" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-b px-3 py-3">
          <Skeleton className="size-10 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function InboxView({ initialConversationId }: { initialConversationId: string | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId);
  const [mode, setMode] = useState<ModeFilter>('ALL');
  const [channel, setChannel] = useState<ChannelFilter>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const search = useDebounced(searchInput.trim(), SEARCH_DEBOUNCE_MS);
  const filter: InboxFilter = { mode, channel, search };
  const list = useInboxConversations(filter);
  const replies = useReplyDrafts();
  const conversations = list.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = mode !== 'ALL' || channel !== 'ALL' || search !== '';

  const select = (id: string | null) => {
    setSelectedId(id);
    router.replace(id === null ? '/inbox' : `/inbox?conversation=${id}`, { scroll: false });
  };

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] max-w-full min-w-0 flex-col gap-3 overflow-x-hidden md:h-[calc(100dvh-3.5rem-2rem)]">
      <div className="hidden md:block">
        <PageHeader title={t.inbox.title} description={t.inbox.description} />
      </div>
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden border-y bg-card md:rounded-xl md:border md:shadow-sm lg:grid-cols-[340px_minmax(0,1fr)]">
        <section
          aria-label={t.inbox.title}
          className={cn(
            'flex min-h-0 min-w-0 flex-col border-r',
            selectedId !== null && 'hidden lg:flex',
          )}
        >
          <div className="space-y-2 border-b p-3">
            <Tabs
              value={mode}
              onValueChange={(v) => {
                if (isModeFilter(v)) setMode(v);
              }}
            >
              <TabsList aria-label={t.inbox.filterLabel} className="w-full">
                <TabsTrigger value="ALL" className="flex-1">
                  {t.inbox.filterAll}
                </TabsTrigger>
                <TabsTrigger value="HUMAN" className="flex-1">
                  {t.inbox.filterHuman}
                </TabsTrigger>
                <TabsTrigger value="AI" className="flex-1">
                  {t.inbox.filterAi}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="flex min-w-0 gap-2">
              <div className="relative min-w-0 flex-1">
                <SearchIcon
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                  }}
                  placeholder={t.inbox.searchPlaceholder}
                  aria-label={t.inbox.searchLabel}
                  maxLength={100}
                  className="pl-8"
                />
              </div>
              <Select
                value={channel}
                onValueChange={(v) => {
                  if (isChannelFilter(v)) setChannel(v);
                }}
              >
                <SelectTrigger aria-label={t.inbox.channelLabel} className="w-32 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{t.inbox.channelAll}</SelectItem>
                  <SelectItem value="WHATSAPP">WhatsApp</SelectItem>
                  <SelectItem value="INSTAGRAM">Instagram</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {list.isPending ? (
            <ListSkeleton />
          ) : list.isError ? (
            <div className="p-3">
              <ErrorState
                error={list.error}
                title={t.inbox.listError}
                retrying={list.isFetching}
                onRetry={() => {
                  void list.refetch();
                }}
              />
            </div>
          ) : conversations.length === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={<InboxIcon className="size-8" />}
                title={filtered ? t.inbox.emptyFiltered : t.inbox.emptyTitle}
                {...(!filtered && { description: t.inbox.emptyDescription })}
                {...(!filtered && {
                  action: (
                    <Button asChild variant="outline" size="sm">
                      <Link href="/channels">{t.inbox.openChannels}</Link>
                    </Button>
                  ),
                })}
              />
            </div>
          ) : (
            <ConversationList
              conversations={conversations}
              selectedId={selectedId}
              onSelect={select}
              hasMore={list.hasNextPage}
              loadingMore={list.isFetchingNextPage}
              onLoadMore={() => {
                void list.fetchNextPage();
              }}
            />
          )}
        </section>
        <section
          aria-label={t.inbox.conversation}
          className={cn(
            'min-h-0 min-w-0 flex-col',
            selectedId === null ? 'hidden lg:flex' : 'flex',
          )}
        >
          {selectedId === null ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon={<MessagesSquareIcon className="size-8" />}
                title={t.inbox.selectTitle}
                description={t.inbox.selectDescription}
              />
            </div>
          ) : (
            <ThreadPanel
              key={selectedId}
              conversationId={selectedId}
              onBack={() => {
                select(null);
              }}
              draft={replies.draftOf(selectedId)}
              onDraftChange={(text) => {
                replies.setText(selectedId, text);
              }}
              onSend={() => {
                void replies.send(selectedId);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}
