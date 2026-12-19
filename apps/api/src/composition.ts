import type { Logger } from './lib/logger';
import type { TokenCipher } from './lib/token-crypto';
import { createAvailabilityService } from './modules/bookings/availability.service';
import { createBookingService } from './modules/bookings/booking.service';
import type { CalendarSyncScheduler } from './modules/bookings/calendar-sync-queue';
import type { ReminderScheduler } from './modules/bookings/reminder-queue';
import { createWaitlistService } from './modules/bookings/waitlist.service';
import { createCalendarConnectionService } from './modules/calendar/calendar-connection.service';
import type { CalendarProvider } from './modules/calendar/calendar-provider';
import type { EngagementScheduler } from './modules/engagement/engagement-queue';
import type { EmailProvider } from './modules/notifications/email-provider';
import type { OutboundWebhookScheduler } from './modules/webhooks/outbound-webhook-queue';

export interface BookingDomainDeps {
  calendarProvider: CalendarProvider;
  cipher: TokenCipher;
  reminders: ReminderScheduler;
  /** PENDING_SYNC retries; absent → no background re-sync. */
  calendarSync?: CalendarSyncScheduler;
  engagement: EngagementScheduler;
  outboundWebhooks: OutboundWebhookScheduler;
  emailProvider: EmailProvider;
  webOrigin: string;
  logger: Logger;
  now: () => Date;
}

/**
 * Calendar → availability → booking → waitlist wiring, shared by the API
 * process (Sandbox, dashboard) and the worker (AI replies on WhatsApp /
 * Instagram), so both run the exact same booking rules.
 */
export function createBookingDomain(deps: BookingDomainDeps) {
  const { logger, now } = deps;
  const calendarService = createCalendarConnectionService({
    provider: deps.calendarProvider,
    cipher: deps.cipher,
    logger,
    now,
    // Once-per-incident "calendar disconnected" alert to OWNER / ADMIN.
    emailProvider: deps.emailProvider,
    webOrigin: deps.webOrigin,
  });
  const availabilityService = createAvailabilityService({ calendarService, logger, now });
  const bookingService = createBookingService({
    calendarService,
    calendarProvider: deps.calendarProvider,
    reminders: deps.reminders,
    ...(deps.calendarSync !== undefined && { calendarSync: deps.calendarSync }),
    engagement: deps.engagement,
    outboundWebhooks: deps.outboundWebhooks,
    logger,
    now,
  });
  const waitlistService = createWaitlistService({
    emailProvider: deps.emailProvider,
    webOrigin: deps.webOrigin,
    logger,
  });
  return { calendarService, availabilityService, bookingService, waitlistService };
}

export type BookingDomain = ReturnType<typeof createBookingDomain>;
