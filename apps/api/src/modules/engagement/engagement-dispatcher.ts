import type { LanguageCode } from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { engagementEmailSubject } from '../notifications/email-messages';
import { type EmailProvider, prefersEmailDelivery } from '../notifications/email-provider';

export type EngagementKind = 'follow_up' | 'review';

/** A fully composed outbound engagement message (no DB access needed to deliver it). */
export interface EngagementMessage {
  kind: EngagementKind;
  tenantId: string;
  conversationId: string | null;
  bookingId: string | null;
  contactId: string;
  channelType: string;
  /** Contact email (reminders / engagement go by email until Meta channels ship). */
  email: string | null;
  businessName: string;
  isSandbox: boolean;
  locale: LanguageCode;
  text: string;
  correlationId: string;
}

export interface EngagementDelivery {
  /** `email`, `log` (no channel yet), `sandbox` (shown in the test chat), or a channel name in Phase 4. */
  delivery: string;
}

/**
 * Delivery seam for Smart Follow-Up and Review Booster. Always called
 * strictly OUTSIDE any DB transaction (Phase 3A performs outbound Meta HTTP
 * calls here); the worker persists the outcome in a separate TX afterwards.
 */
export interface EngagementDispatcher {
  dispatch(message: EngagementMessage): Promise<EngagementDelivery>;
}

/**
 * Sprint 2B dispatcher: structured log without PII (ids only, never the
 * text). Sandbox conversations are "delivered" by the worker writing the
 * message into the test chat.
 */
export function createLoggingEngagementDispatcher(logger: Logger): EngagementDispatcher {
  return createEngagementDispatcher({ logger });
}

/**
 * Sprint 2C dispatcher: contacts with an email and no Meta channel get the
 * localized text by email (a failure throws, so the worker releases the claim
 * and BullMQ retries). Everyone else keeps the log / sandbox delivery.
 */
export function createEngagementDispatcher(deps: {
  logger: Logger;
  emailProvider?: EmailProvider;
}): EngagementDispatcher {
  const { logger, emailProvider } = deps;
  return {
    async dispatch(message) {
      if (emailProvider !== undefined && prefersEmailDelivery(message.email, message.channelType)) {
        const { id } = await emailProvider.send({
          to: message.email,
          subject: engagementEmailSubject(message.locale, message.kind, message.businessName),
          text: message.text,
        });
        logger.info(
          {
            kind: message.kind,
            tenantId: message.tenantId,
            bookingId: message.bookingId,
            contactId: message.contactId,
            emailId: id,
            delivery: 'email',
            correlationId: message.correlationId,
          },
          'engagement message dispatched',
        );
        return { delivery: 'email' };
      }
      const delivery = message.isSandbox ? 'sandbox' : 'log';
      logger.info(
        {
          kind: message.kind,
          tenantId: message.tenantId,
          conversationId: message.conversationId,
          bookingId: message.bookingId,
          contactId: message.contactId,
          channel: message.channelType,
          locale: message.locale,
          delivery,
          correlationId: message.correlationId,
        },
        'engagement message dispatched',
      );
      return { delivery };
    },
  };
}
