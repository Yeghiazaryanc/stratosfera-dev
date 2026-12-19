'use client';

import { type BookingDto, toLocalDate } from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAvailability, useRescheduleBooking } from '@/hooks/use-bookings';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { formatBookingWhen } from './format';
import {
  TimePicker,
  type TimeSelection,
  buildAvailabilityQuery,
  initialTimeSelection,
  isSelectionBookable,
} from './time-picker';

export function RescheduleDialog({
  booking,
  timezone,
  onOpenChange,
}: {
  /** null → closed. */
  booking: BookingDto | null;
  timezone: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={booking !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.bookings.dialogRescheduleTitle}</DialogTitle>
          <DialogDescription>{t.bookings.dialogRescheduleDescription}</DialogDescription>
        </DialogHeader>
        {booking !== null && (
          <RescheduleForm
            key={booking.id}
            booking={booking}
            timezone={timezone}
            onDone={() => {
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RescheduleForm({
  booking,
  timezone,
  onDone,
}: {
  booking: BookingDto;
  timezone: string;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const reschedule = useRescheduleBooking();
  const [today] = useState(() => toLocalDate(new Date(), timezone));
  const [selection, setSelection] = useState<TimeSelection>(() => ({
    ...initialTimeSelection(today),
    date: toLocalDate(new Date(booking.startAt), timezone),
  }));
  const [formError, setFormError] = useState('');
  const mode = booking.bookingMode;
  const guests = {
    partySize: booking.partySize ?? 1,
    adults: booking.adultsCount ?? 1,
    children: booking.childrenCount ?? 0,
    quantity: booking.quantity,
  };
  const query = buildAvailabilityQuery(
    mode,
    booking.serviceId,
    booking.resourceId,
    selection,
    guests,
  );
  const availability = useAvailability(query);
  const bookable = isSelectionBookable(mode, selection, availability.data);
  const pending = reschedule.isPending;

  const submit = () => {
    if (pending || !bookable) return;
    setFormError('');
    const patch =
      mode === 'MULTI_DAY'
        ? { checkInDate: selection.checkIn, checkOutDate: selection.checkOut }
        : { startAt: selection.startAt ?? '' };
    reschedule.mutate(
      { id: booking.id, patch: { ...patch, resourceId: booking.resourceId } },
      {
        onSuccess: () => {
          toast.success(t.bookings.rescheduled);
          onDone();
        },
        onError: (err) => {
          if (isApiError(err) && err.code === 'SLOT_UNAVAILABLE') {
            setSelection((s) => ({ ...s, startAt: null }));
            setFormError(t.bookings.slotTaken);
            return;
          }
          setFormError(errorMessage(err));
        },
      },
    );
  };

  return (
    <form
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <p className="font-medium break-words">
          {booking.serviceName ?? '—'} · {booking.resourceName}
        </p>
        <p className="text-muted-foreground tabular-nums">
          {formatBookingWhen(booking, locale, timezone)}
        </p>
      </div>
      <TimePicker
        mode={mode}
        today={today}
        timezone={timezone}
        selection={selection}
        onChange={setSelection}
        availability={query === null ? null : availability}
        disabled={pending}
        idPrefix="rs"
      />
      {formError !== '' && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onDone}>
          {t.common.cancel}
        </Button>
        <Button type="submit" disabled={pending || !bookable}>
          {pending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {pending ? t.common.saving : bookable ? t.bookings.saveNewTime : t.bookings.pickSlot}
        </Button>
      </DialogFooter>
    </form>
  );
}
