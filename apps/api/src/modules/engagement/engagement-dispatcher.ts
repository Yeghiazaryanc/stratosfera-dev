import type { LanguageCode } from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { engagementEmailSubject } from '../notifications/email-messages';
import type { MetaOutbound } from '../meta/meta-outbound';
import { type EmailProvider, emailTarget } from '../notifications/email-provider';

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
  /** Resend idempotency key: the same for every attempt of one claimed message. */
  emailKey: string;
  /** Review Booster link (WhatsApp template parameter outside the 24h window). */
  reviewLink: string | null;
  correlationId: string;
}

export interface EngagementDelivery {
  /**
   * `email`, `log`, `sandbox` (test chat), `whatsapp`, `whatsapp_template`,
   * `instagram`, or `unconfirmed` (may have been delivered: never send again).
   */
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
 * WhatsApp / Instagram contacts of a connected channel get the text through
 * Meta (WhatsApp review requests use a Utility template outside the 24h
 * window). Contacts with an email and no usable Meta route get the localized
 * text by email (a failure throws, so the worker releases the claim and
 * BullMQ retries). Everyone else keeps the log / sandbox delivery.
 */
export function createEngagementDispatcher(deps: {
  logger: Logger;
  emailProvider?: EmailProvider;
  meta?: MetaOutbound;
}): EngagementDispatcher {
  const { logger, emailProvider, meta } = deps;
  return {
    async dispatch(message) {
      let metaFallback = false;
      if (
        meta !== undefined &&
        !message.isSandbox &&
        (message.channelType === 'WHATSAPP' || message.channelType === 'INSTAGRAM')
      ) {
        const result = await meta.deliver({
          tenantId: message.tenantId,
          contactId: message.contactId,
          channelType: message.channelType,
          kind: message.kind,
          text: message.text,
          templateParams:
            message.kind === 'review' && message.reviewLink !== null
              ? [message.businessName, message.reviewLink]
              : null,
          locale: message.locale,
          correlationId: message.correlationId,
        });
        if (result.delivery !== 'fallback') {
          logger.info(
            {
              kind: message.kind,
              tenantId: message.tenantId,
              conversationId: message.conversationId,
              contactId: message.contactId,
              delivery: result.delivery,
              correlationId: message.correlationId,
            },
            'engagement message dispatched',
          );
          return { delivery: result.delivery };
        }
        metaFallback = true;
      }
      const emailTo = emailTarget(message.email, message.channelType, metaFallback);
      if (emailProvider !== undefined && emailTo !== null) {
        const { id } = await emailProvider.send({
          to: emailTo,
          subject: engagementEmailSubject(message.locale, message.kind, message.businessName),
          text: message.text,
          idempotencyKey: message.emailKey,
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
