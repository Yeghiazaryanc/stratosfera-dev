'use client';

import {
  type AvailabilityQuery,
  type AvailabilityResponse,
  type BookingMode,
  addLocalDays,
  formatMinorCurrency,
} from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';
import { formatSlotTime } from './format';

/** What the user has picked so far; owned by the dialog. */
export interface TimeSelection {
  date: string;
  startAt: string | null;
  checkIn: string;
  checkOut: string;
}

export function initialTimeSelection(today: string): TimeSelection {
  return { date: today, startAt: null, checkIn: today, checkOut: addLocalDays(today, 1) };
}

export interface Guests {
  partySize: number;
  adults: number;
  children: number;
  /** Identical parallel units (multi-unit resources); 1 = default. */
  quantity: number;
}

/** null until the selection is complete enough to ask the API. */
export function buildAvailabilityQuery(
  mode: BookingMode,
  serviceId: string | null,
  resourceId: string | null,
  selection: TimeSelection,
  guests: Guests,
): AvailabilityQuery | null {
  if (serviceId === null) return null;
  const resource = {
    ...(resourceId === null ? {} : { resourceId }),
    ...(guests.quantity > 1 ? { quantity: guests.quantity } : {}),
  };
  if (mode === 'MULTI_DAY') {
    if (selection.checkIn === '' || selection.checkOut === '') return null;
    return {
      serviceId,
      checkIn: selection.checkIn,
      checkOut: selection.checkOut,
      adults: guests.adults,
      children: guests.children,
      ...resource,
    };
  }
  if (selection.date === '') return null;
  return {
    serviceId,
    date: selection.date,
    ...(mode === 'TABLE' ? { partySize: guests.partySize } : {}),
    ...resource,
  };
}

/** True when the loaded availability covers exactly this selection. */
export function isSelectionBookable(
  mode: BookingMode,
  selection: TimeSelection,
  availability: AvailabilityResponse | undefined,
): boolean {
  if (availability === undefined) return false;
  if (availability.mode === 'MULTI_DAY') {
    return (
      mode === 'MULTI_DAY' &&
      availability.available &&
      availability.checkInDate === selection.checkIn &&
      availability.checkOutDate === selection.checkOut
    );
  }
  return (
    mode !== 'MULTI_DAY' &&
    availability.date === selection.date &&
    availability.slots.some((slot) => slot.startAt === selection.startAt)
  );
}

export function TimePicker({
  mode,
  today,
  timezone,
  selection,
  onChange,
  availability,
  disabled,
  idPrefix,
}: {
  mode: BookingMode;
  today: string;
  timezone: string;
  selection: TimeSelection;
  onChange: (next: TimeSelection) => void;
  availability: UseQueryResult<AvailabilityResponse> | null;
  disabled: boolean;
  idPrefix: string;
}) {
  const { t, locale } = useI18n();
  const data = availability?.data;

  const status = (() => {
    if (availability === null) return null;
    if (availability.isPending) {
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />{' '}
          {t.bookings.slotsLoading}
        </p>
      );
    }
    if (availability.isError) {
      return (
        <div className="flex flex-wrap items-center gap-2 text-sm text-destructive" role="alert">
          {isApiError(availability.error) && availability.error.code === 'SERVICE_UNAVAILABLE'
            ? t.bookings.slotsCalendarUnavailable
            : t.bookings.slotsError}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={availability.isFetching}
            onClick={() => void availability.refetch()}
          >
            {t.common.retry}
          </Button>
        </div>
      );
    }
    return null;
  })();

  if (mode === 'MULTI_DAY') {
    return (
      <div className="grid gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField id={`${idPrefix}-checkin`} label={t.bookings.fieldCheckIn}>
            <Input
              id={`${idPrefix}-checkin`}
              type="date"
              min={today}
              value={selection.checkIn}
              disabled={disabled}
              onChange={(e) => {
                const checkIn = e.target.value;
                const checkOut =
                  checkIn !== '' && selection.checkOut <= checkIn
                    ? addLocalDays(checkIn, 1)
                    : selection.checkOut;
                onChange({ ...selection, checkIn, checkOut });
              }}
            />
          </FormField>
          <FormField id={`${idPrefix}-checkout`} label={t.bookings.fieldCheckOut}>
            <Input
              id={`${idPrefix}-checkout`}
              type="date"
              min={selection.checkIn === '' ? today : addLocalDays(selection.checkIn, 1)}
              value={selection.checkOut}
              disabled={disabled}
              onChange={(e) => {
                onChange({ ...selection, checkOut: e.target.value });
              }}
            />
          </FormField>
        </div>
        {status ??
          (data?.mode === 'MULTI_DAY' && (
            <p
              aria-live="polite"
              className={cn(
                'rounded-md px-3 py-2 text-sm',
                data.available
                  ? 'bg-success-soft text-success-soft-foreground'
                  : 'bg-danger-soft text-danger-soft-foreground',
              )}
            >
              {!data.available
                ? t.bookings.stayUnavailable
                : data.totalPriceMinor === null
                  ? fmt(t.bookings.stayQuoteNoTotal, { nights: data.nightsCount })
                  : fmt(t.bookings.stayQuote, {
                      nights: data.nightsCount,
                      total: formatMinorCurrency(data.totalPriceMinor, data.currency),
                    })}
            </p>
          ))}
      </div>
    );
  }

  const slots = data?.mode === 'HOURLY' || data?.mode === 'TABLE' ? data : undefined;
  return (
    <div className="grid gap-3">
      <FormField id={`${idPrefix}-date`} label={t.bookings.fieldDate} className="sm:max-w-48">
        <Input
          id={`${idPrefix}-date`}
          type="date"
          min={today}
          value={selection.date}
          disabled={disabled}
          onChange={(e) => {
            onChange({ ...selection, date: e.target.value, startAt: null });
          }}
        />
      </FormField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="mb-1 text-sm font-medium">{t.bookings.slotsTitle}</legend>
        {status ??
          (slots === undefined ? null : slots.closed ? (
            <p className="text-sm text-muted-foreground">{t.bookings.slotsClosed}</p>
          ) : slots.slots.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.bookings.slotsEmpty}</p>
          ) : (
            <div
              className={cn(
                'grid max-h-48 grid-cols-3 gap-2 overflow-y-auto pr-1 sm:grid-cols-4',
                availability?.isFetching === true && 'opacity-60',
              )}
            >
              {slots.slots.map((slot) => {
                const selected = slot.startAt === selection.startAt;
                return (
                  <Button
                    key={slot.startAt}
                    type="button"
                    size="sm"
                    variant={selected ? 'default' : 'outline'}
                    aria-pressed={selected}
                    disabled={disabled}
                    className="tabular-nums"
                    onClick={() => {
                      onChange({ ...selection, startAt: slot.startAt });
                    }}
                  >
                    {formatSlotTime(slot.startAt, locale, timezone)}
                  </Button>
                );
              })}
            </div>
          ))}
      </fieldset>
    </div>
  );
}
