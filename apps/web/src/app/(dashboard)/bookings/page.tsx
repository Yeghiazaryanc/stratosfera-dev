import { CalendarRedirectResultSchema } from '@stratosfera/shared';
import type { Metadata } from 'next';
import { BookingsView } from '@/components/bookings/bookings-view';

export const metadata: Metadata = { title: 'Appointments' };

/** `?calendar=connected|error` is set by the Google OAuth callback redirect. */
export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { calendar } = await searchParams;
  const parsed = CalendarRedirectResultSchema.safeParse(calendar);
  return <BookingsView calendarResult={parsed.success ? parsed.data : null} />;
}
