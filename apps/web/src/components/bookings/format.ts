import { type BookingDto, SupportedCurrencySchema, formatMinorCurrency } from '@stratosfera/shared';
import type { ActiveLocale } from '@/lib/i18n/config';
import { formatDate, formatTime, formatWeekdayDayMonth } from '@/lib/i18n/date-format';

/** Booking rows carry the currency as stored; unknown codes degrade to a plain number. */
export function formatBookingValue(minor: number, currency: string): string {
  const parsed = SupportedCurrencySchema.safeParse(currency);
  return parsed.success ? formatMinorCurrency(minor, parsed.data) : `${String(minor)} ${currency}`;
}

/** Times are always shown in the business timezone, never the viewer's. */
export function formatSlotTime(iso: string, locale: ActiveLocale, timezone: string): string {
  return formatTime(locale, iso, { timeZone: timezone, hourCycle: 'h23' });
}

export function formatBookingWhen(
  booking: BookingDto,
  locale: ActiveLocale,
  timezone: string,
): string {
  const opts = { timeZone: timezone };
  if (booking.bookingMode === 'MULTI_DAY') {
    return `${formatDate(locale, booking.startAt, opts)} – ${formatDate(locale, booking.endAt, opts)}`;
  }
  const date = formatWeekdayDayMonth(locale, booking.startAt, opts);
  return `${date}, ${formatSlotTime(booking.startAt, locale, timezone)}–${formatSlotTime(booking.endAt, locale, timezone)}`;
}
