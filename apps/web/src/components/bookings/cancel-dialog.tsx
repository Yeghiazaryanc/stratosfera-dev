'use client';

import type { BookingDto } from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useCancelBooking } from '@/hooks/use-bookings';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatBookingWhen } from './format';

export function CancelBookingDialog({
  booking,
  timezone,
  onOpenChange,
}: {
  booking: BookingDto | null;
  timezone: string;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const cancel = useCancelBooking();

  const confirm = async () => {
    if (booking === null || cancel.isPending) return;
    try {
      await cancel.mutateAsync(booking);
      toast.success(t.bookings.cancelled);
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(t.common.couldNotSave, { description: errorMessage(err) });
    }
  };

  return (
    <AlertDialog
      open={booking !== null}
      onOpenChange={(open) => {
        if (!cancel.isPending) onOpenChange(open);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t.bookings.cancelTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {booking !== null &&
              fmt(t.bookings.cancelDescription, {
                service: booking.serviceName ?? '—',
                name: booking.customerName ?? t.bookings.unknownCustomer,
                when: formatBookingWhen(booking, locale, timezone),
              })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={cancel.isPending}>
            {t.bookings.keepBooking}
          </AlertDialogCancel>
          <Button variant="destructive" disabled={cancel.isPending} onClick={() => void confirm()}>
            {cancel.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {t.bookings.cancelBooking}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
