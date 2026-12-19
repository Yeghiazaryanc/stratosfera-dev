'use client';

import type { BookingDto, BookingStatus } from '@stratosfera/shared';
import {
  BotIcon,
  CalendarCheckIcon,
  CalendarClockIcon,
  Loader2Icon,
  MoonIcon,
  XCircleIcon,
} from 'lucide-react';
import { useState } from 'react';
import { EmptyState, ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { type BookingFilter, useBookings } from '@/hooks/use-bookings';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';
import { formatBookingValue, formatBookingWhen } from './format';

const FILTERS: readonly BookingFilter[] = ['upcoming', 'all', 'cancelled'];

const STATUS_VARIANT: Readonly<Record<BookingStatus, 'success' | 'muted' | 'warning' | 'danger'>> =
  {
    CONFIRMED: 'success',
    PENDING: 'warning',
    CANCELLED: 'muted',
    NO_SHOW: 'danger',
  };

export function AppointmentsList({
  timezone,
  onReschedule,
  onCancel,
}: {
  timezone: string;
  onReschedule: (booking: BookingDto) => void;
  onCancel: (booking: BookingDto) => void;
}) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState<BookingFilter>('upcoming');
  // Captured once per mount: keeps the "upcoming" query key stable.
  const [nowIso] = useState(() => new Date().toISOString());
  const bookings = useBookings(filter, nowIso);
  const items = bookings.data?.pages.flatMap((p) => p.items) ?? [];
  // Legs per combo among loaded rows (badge shows "Combo 1/2").
  const comboSizes = new Map<string, number>();
  for (const b of items) {
    if (b.comboGroupId !== null) {
      comboSizes.set(b.comboGroupId, (comboSizes.get(b.comboGroupId) ?? 0) + 1);
    }
  }
  const filterLabel: Readonly<Record<BookingFilter, string>> = {
    upcoming: t.bookings.filterUpcoming,
    all: t.bookings.filterAll,
    cancelled: t.bookings.filterCancelled,
  };
  const emptyTitle: Readonly<Record<BookingFilter, string>> = {
    upcoming: t.bookings.emptyUpcomingTitle,
    all: t.bookings.emptyAllTitle,
    cancelled: t.bookings.emptyCancelledTitle,
  };

  const isActionable = (b: BookingDto) =>
    b.status === 'CONFIRMED' && new Date(b.endAt).getTime() > Date.now();
  const customer = (b: BookingDto) => b.customerName ?? t.bookings.unknownCustomer;

  const guestsLabel = (b: BookingDto): string | null => {
    if (b.bookingMode === 'TABLE' && b.partySize !== null)
      return fmt(t.bookings.guests, { n: b.partySize });
    if (b.bookingMode === 'MULTI_DAY' && b.adultsCount !== null) {
      return fmt(t.bookings.guests, { n: b.adultsCount + (b.childrenCount ?? 0) });
    }
    return null;
  };

  const badges = (b: BookingDto) => (
    <div className="flex flex-wrap gap-1.5">
      <Badge variant={STATUS_VARIANT[b.status]}>{t.bookings.status[b.status]}</Badge>
      {b.bookedBy === 'AI' && (
        <Badge variant="info">
          <BotIcon aria-hidden="true" /> {t.bookings.bookedByAi}
        </Badge>
      )}
      {b.comboGroupId !== null && b.comboPosition !== null && (
        <Badge variant="outline">
          {fmt(t.bookings.comboBadge, {
            position: b.comboPosition,
            total: Math.max(comboSizes.get(b.comboGroupId) ?? 1, b.comboPosition),
          })}
        </Badge>
      )}
      {b.quantity > 1 && (
        <Badge variant="outline">{fmt(t.bookings.quantityBadge, { count: b.quantity })}</Badge>
      )}
      {b.isAfterHoursBooking && (
        <Badge variant="warning">
          <MoonIcon aria-hidden="true" /> {t.bookings.afterHours}
        </Badge>
      )}
      {b.calendarSyncStatus !== 'NOT_CONNECTED' && (
        <Badge variant={b.calendarSyncStatus === 'FAILED' ? 'danger' : 'outline'}>
          {t.bookings.sync[b.calendarSyncStatus]}
        </Badge>
      )}
    </div>
  );

  const actions = (b: BookingDto) =>
    isActionable(b) ? (
      <div className="flex justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-label={fmt(t.bookings.rescheduleLabel, { name: customer(b) })}
          disabled={b.serviceId === null}
          onClick={() => {
            onReschedule(b);
          }}
        >
          <CalendarClockIcon aria-hidden="true" />
          <span className="lg:sr-only">{t.bookings.reschedule}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          aria-label={fmt(t.bookings.cancelLabel, { name: customer(b) })}
          onClick={() => {
            onCancel(b);
          }}
        >
          <XCircleIcon aria-hidden="true" />
          <span className="lg:sr-only">{t.bookings.cancelBooking}</span>
        </Button>
      </div>
    ) : null;

  const loadMore = bookings.hasNextPage && (
    <div className="p-3 text-center">
      <Button
        variant="outline"
        size="sm"
        disabled={bookings.isFetchingNextPage}
        onClick={() => void bookings.fetchNextPage()}
      >
        {bookings.isFetchingNextPage && <Loader2Icon className="animate-spin" aria-hidden="true" />}
        {t.common.loadMore}
      </Button>
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4">
      <div
        role="group"
        aria-label={t.bookings.filterLabel}
        className="inline-flex w-full rounded-lg bg-muted p-[3px] sm:w-fit"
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

      {bookings.isPending ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : bookings.isError ? (
        <ErrorState
          error={bookings.error}
          onRetry={() => void bookings.refetch()}
          retrying={bookings.isFetching}
          title={t.bookings.loadError}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<CalendarCheckIcon className="size-8" />}
          title={emptyTitle[filter]}
          {...(filter === 'upcoming' ? { description: t.bookings.emptyUpcomingDescription } : {})}
        />
      ) : (
        <>
          <ul className="grid gap-3 md:hidden" aria-label={t.bookings.title}>
            {items.map((b) => {
              const guests = guestsLabel(b);
              return (
                <li key={b.id} className="min-w-0 rounded-xl border bg-card p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium break-words">{customer(b)}</p>
                      <p className="text-sm text-muted-foreground tabular-nums">
                        {formatBookingWhen(b, locale, timezone)}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {formatBookingValue(b.estimatedValueMinor, b.currency)}
                    </span>
                  </div>
                  <p className="mt-2 text-sm break-words">
                    {b.serviceName ?? '—'} · {b.resourceName}
                    {guests !== null && <span className="text-muted-foreground"> · {guests}</span>}
                  </p>
                  <div className="mt-2">{badges(b)}</div>
                  {isActionable(b) && <div className="mt-2 border-t pt-2">{actions(b)}</div>}
                </li>
              );
            })}
            {loadMore !== false && <li>{loadMore}</li>}
          </ul>
          <Card className="hidden gap-0 overflow-hidden py-0 md:flex">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">{t.bookings.title}</caption>
                <thead className="border-b bg-muted/60 text-left text-xs text-muted-foreground uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.bookings.colWhen}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.bookings.colCustomer}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.bookings.colService}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">
                      {t.bookings.colValue}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.bookings.colStatus}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">
                      <span className="sr-only">{t.bookings.colActions}</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((b) => {
                    const guests = guestsLabel(b);
                    return (
                      <tr
                        key={b.id}
                        className={b.status === 'CONFIRMED' ? undefined : 'text-muted-foreground'}
                      >
                        <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                          {formatBookingWhen(b, locale, timezone)}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium">{customer(b)}</p>
                          {b.customerPhone !== null && (
                            <p className="text-xs text-muted-foreground tabular-nums">
                              {b.customerPhone}
                            </p>
                          )}
                          {b.customerEmail !== null && (
                            <p className="text-xs break-all text-muted-foreground">
                              {b.customerEmail}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <p>{b.serviceName ?? '—'}</p>
                          <p className="text-xs text-muted-foreground">
                            {b.resourceName}
                            {guests !== null && ` · ${guests}`}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">
                          {formatBookingValue(b.estimatedValueMinor, b.currency)}
                        </td>
                        <td className="px-4 py-3">{badges(b)}</td>
                        <td className="px-4 py-3">{actions(b)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {loadMore !== false && <div className="border-t">{loadMore}</div>}
          </Card>
        </>
      )}
    </div>
  );
}
