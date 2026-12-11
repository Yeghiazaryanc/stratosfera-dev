import { type BookingDto, SupportedCurrencySchema, formatMinorCurrency } from '@stratosfera/shared';

/** Booking rows carry the currency as stored; unknown codes degrade to a plain number. */
export function formatBookingValue(minor: number, currency: string): string {
  const parsed = SupportedCurrencySchema.safeParse(currency);
  return parsed.success ? formatMinorCurrency(minor, parsed.data) : `${String(minor)} ${currency}`;
}

/** Times are always shown in the business timezone, never the viewer's. */
export function formatSlotTime(iso: string, intl: string, timezone: string): string {
  return new Intl.DateTimeFormat(intl, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: timezone,
  }).format(new Date(iso));
}

export function formatBookingWhen(booking: BookingDto, intl: string, timezone: string): string {
  const start = new Date(booking.startAt);
  const end = new Date(booking.endAt);
  if (booking.bookingMode === 'MULTI_DAY') {
    const day = new Intl.DateTimeFormat(intl, { dateStyle: 'medium', timeZone: timezone });
    return `${day.format(start)} – ${day.format(end)}`;
  }
  const date = new Intl.DateTimeFormat(intl, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: timezone,
  }).format(start);
  return `${date}, ${formatSlotTime(booking.startAt, intl, timezone)}–${formatSlotTime(booking.endAt, intl, timezone)}`;
}
