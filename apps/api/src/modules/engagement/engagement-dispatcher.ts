import type { LanguageCode } from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';

export type EngagementKind = 'follow_up' | 'review';

/** A fully composed outbound engagement message (no DB access needed to deliver it). */
export interface EngagementMessage {
  kind: EngagementKind;
  tenantId: string;
  conversationId: string | null;
  bookingId: string | null;
  contactId: string;
  channelType: string;
  isSandbox: boolean;
  locale: LanguageCode;
  text: string;
  correlationId: string;
}

export interface EngagementDelivery {
  /** `log` (no channel yet), `sandbox` (shown in the test chat), or a channel name in Phase 3A. */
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
  return {
    dispatch(message) {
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
      return Promise.resolve({ delivery });
    },
  };
}
