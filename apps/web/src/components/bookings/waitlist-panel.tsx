'use client';

import { WAITLIST_STATUSES, type WaitlistEntryDto, type WaitlistStatus } from '@stratosfera/shared';
import {
  BellRingIcon,
  CalendarCheckIcon,
  ListTodoIcon,
  Loader2Icon,
  XCircleIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useUpdateWaitlistStatus, useWaitlist, type WaitlistFilter } from '@/hooks/use-waitlist';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

const FILTERS: readonly WaitlistFilter[] = ['OPEN', ...WAITLIST_STATUSES.slice(1), 'ALL'];

const STATUS_VARIANT: Readonly<Record<WaitlistStatus, 'success' | 'muted' | 'warning' | 'info'>> = {
  OPEN: 'warning',
  NOTIFIED: 'info',
  BOOKED: 'success',
  CANCELLED: 'muted',
};

/** Next steps a team member can take from each status (terminal states have none). */
const NEXT_ACTIONS: Readonly<Record<WaitlistStatus, readonly WaitlistStatus[]>> = {
  OPEN: ['NOTIFIED', 'BOOKED', 'CANCELLED'],
  NOTIFIED: ['BOOKED', 'CANCELLED'],
  BOOKED: [],
  CANCELLED: [],
};

const ACTION_ICON = {
  OPEN: ListTodoIcon,
  NOTIFIED: BellRingIcon,
  BOOKED: CalendarCheckIcon,
  CANCELLED: XCircleIcon,
} as const satisfies Record<WaitlistStatus, unknown>;

export function WaitlistPanel() {
  const { t, intl } = useI18n();
  const [filter, setFilter] = useState<WaitlistFilter>('OPEN');
  const waitlist = useWaitlist(filter);
  const update = useUpdateWaitlistStatus();
  const items = waitlist.data?.pages.flatMap((p) => p.items) ?? [];
  const pendingId = update.isPending ? update.variables.id : null;

  const filterLabel: Readonly<Record<WaitlistFilter, string>> = {
    ...t.waitlist.status,
    ALL: t.waitlist.filterAll,
  };
  const customer = (e: WaitlistEntryDto) => e.customerName ?? t.bookings.unknownCustomer;
  const createdAt = (e: WaitlistEntryDto) =>
    new Intl.DateTimeFormat(intl, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(e.createdAt),
    );
  const preference = (e: WaitlistEntryDto) =>
    [e.preferredDate ?? t.waitlist.anyDate, e.preferredTimeNote]
      .filter((v) => v !== null)
      .join(' · ');
  const contactLines = (e: WaitlistEntryDto) =>
    [e.customerPhone, e.customerEmail].filter((v): v is string => v !== null);

  const changeStatus = (e: WaitlistEntryDto, status: WaitlistStatus) => {
    if (update.isPending) return;
    update.mutate(
      { id: e.id, status },
      {
        onSuccess: () => {
          toast.success(fmt(t.waitlist.updated, { status: t.waitlist.status[status] }));
        },
        onError: (err) => {
          toast.error(t.common.couldNotSave, { description: errorMessage(err) });
        },
      },
    );
  };

  const actions = (e: WaitlistEntryDto) => {
    const next = NEXT_ACTIONS[e.status];
    if (next.length === 0) return null;
    return (
      <div className="flex flex-wrap justify-end gap-1">
        {next.map((status) => {
          const Icon = ACTION_ICON[status];
          const busy = pendingId === e.id && update.variables?.status === status;
          return (
            <Button
              key={status}
              variant="ghost"
              size="sm"
              className={
                status === 'CANCELLED' ? 'text-destructive hover:text-destructive' : undefined
              }
              disabled={update.isPending}
              aria-label={fmt(t.waitlist.actionLabel[status], { name: customer(e) })}
              onClick={() => {
                changeStatus(e, status);
              }}
            >
              {busy ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <Icon aria-hidden="true" />
              )}
              <span>{t.waitlist.action[status]}</span>
            </Button>
          );
        })}
      </div>
    );
  };

  const loadMore = waitlist.hasNextPage && (
    <div className="p-3 text-center">
      <Button
        variant="outline"
        size="sm"
        disabled={waitlist.isFetchingNextPage}
        onClick={() => void waitlist.fetchNextPage()}
      >
        {waitlist.isFetchingNextPage && <Loader2Icon className="animate-spin" aria-hidden="true" />}
        {t.common.loadMore}
      </Button>
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">{t.waitlist.description}</p>
      <div
        role="group"
        aria-label={t.waitlist.filterLabel}
        className="flex w-full flex-wrap rounded-lg bg-muted p-[3px] sm:w-fit"
      >
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => {
              setFilter(f);
            }}
            className={cn(
              'h-10 flex-1 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none md:h-8',
              filter === f && 'bg-card text-foreground shadow-sm',
            )}
          >
            {filterLabel[f]}
          </button>
        ))}
      </div>

      {waitlist.isPending ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : waitlist.isError ? (
        <ErrorState
          error={waitlist.error}
          onRetry={() => void waitlist.refetch()}
          retrying={waitlist.isFetching}
          title={t.waitlist.loadError}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ListTodoIcon className="size-8" />}
          title={t.waitlist.emptyTitle}
          description={t.waitlist.emptyDescription}
        />
      ) : (
        <>
          <ul className="grid gap-3 md:hidden" aria-label={t.waitlist.tab}>
            {items.map((e) => (
              <li key={e.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{customer(e)}</p>
                    {contactLines(e).map((line) => (
                      <p key={line} className="text-xs break-all text-muted-foreground">
                        {line}
                      </p>
                    ))}
                  </div>
                  <Badge variant={STATUS_VARIANT[e.status]}>{t.waitlist.status[e.status]}</Badge>
                </div>
                <p className="mt-2 text-sm break-words">
                  {e.serviceName ?? t.waitlist.anyService}
                  <span className="text-muted-foreground"> · {preference(e)}</span>
                </p>
                {e.notes !== null && (
                  <p className="mt-1 text-sm break-words text-muted-foreground">{e.notes}</p>
                )}
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  {fmt(t.waitlist.addedAt, { when: createdAt(e) })}
                </p>
                {NEXT_ACTIONS[e.status].length > 0 && (
                  <div className="mt-2 border-t pt-2">{actions(e)}</div>
                )}
              </li>
            ))}
            {loadMore !== false && <li>{loadMore}</li>}
          </ul>
          <Card className="hidden gap-0 overflow-hidden py-0 md:flex">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">{t.waitlist.tab}</caption>
                <thead className="border-b bg-muted/60 text-left text-xs text-muted-foreground uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.waitlist.colCustomer}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.waitlist.colService}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.waitlist.colPreference}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.waitlist.colAdded}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.waitlist.colStatus}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">
                      <span className="sr-only">{t.bookings.colActions}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((e) => (
                    <tr
                      key={e.id}
                      className={
                        e.status === 'OPEN' || e.status === 'NOTIFIED'
                          ? undefined
                          : 'text-muted-foreground'
                      }
                    >
                      <td className="px-4 py-3">
                        <p className="font-medium">{customer(e)}</p>
                        {contactLines(e).map((line) => (
                          <p key={line} className="text-xs break-all text-muted-foreground">
                            {line}
                          </p>
                        ))}
                      </td>
                      <td className="px-4 py-3">{e.serviceName ?? t.waitlist.anyService}</td>
                      <td className="px-4 py-3">
                        <p className="tabular-nums">{preference(e)}</p>
                        {e.notes !== null && (
                          <p className="max-w-xs text-xs break-words text-muted-foreground">
                            {e.notes}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums">{createdAt(e)}</td>
                      <td className="px-4 py-3">
                        <Badge variant={STATUS_VARIANT[e.status]}>
                          {t.waitlist.status[e.status]}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">{actions(e)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {loadMore}
          </Card>
        </>
      )}
    </div>
  );
}
