import { withTenantContext } from '@stratosfera/db';
import {
  type LanguageCode,
  META_FREEFORM_WINDOW_MS,
  type MetaChannelType,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { TokenCipher } from '../../lib/token-crypto';
import type { InboxEventPublisher } from '../inbox/inbox-events';
import { loadActiveMetaConnection } from './meta-credentials';
import {
  AMBIGUOUS_SEND_ALERT,
  META_HTTP_TIMEOUT_MS,
  type MetaProvider,
  MetaProviderError,
} from './meta-provider';
import {
  type OutboundKind,
  advanceLastMessageAt,
  discardRejectedMessage,
  lockConversationRow,
  markMessageSent,
  markMessageUnconfirmed,
} from './outbound-message';

export interface MetaOutboundInput {
  tenantId: string;
  contactId: string;
  channelType: MetaChannelType;
  kind: OutboundKind;
  /** Localized freeform text (inside the 24h window). */
  text: string;
  /** WhatsApp Utility template body params; `null` → no template for this kind. */
  templateParams: readonly string[] | null;
  locale: LanguageCode;
  correlationId: string;
}

export type MetaOutboundResult =
  | { delivery: 'whatsapp' | 'whatsapp_template' | 'instagram' }
  /** Meta may have delivered it: never send it again, not even by email. */
  | { delivery: 'unconfirmed' }
  | { delivery: 'fallback'; reason: 'not_connected' | 'outside_window' | 'send_rejected' };

/** Meta template language codes for the templated outbound locales. */
const TEMPLATE_LANGUAGE: Readonly<Record<LanguageCode, string>> = {
  en: 'en_US',
  ru: 'ru',
  hy: 'hy',
};

export function templateLanguageCode(locale: LanguageCode): string {
  return TEMPLATE_LANGUAGE[locale];
}

/** Pure: freeform inside 23.5h, WhatsApp template outside, otherwise fall back. */
export function chooseOutboundRoute(input: {
  channelType: MetaChannelType;
  lastCustomerMessageAt: Date | null;
  hasTemplate: boolean;
  nowMs: number;
}): 'freeform' | 'template' | 'fallback' {
  const inWindow =
    input.lastCustomerMessageAt !== null &&
    input.nowMs - input.lastCustomerMessageAt.getTime() < META_FREEFORM_WINDOW_MS;
  if (inWindow) return 'freeform';
  if (input.channelType === 'WHATSAPP' && input.hasTemplate) return 'template';
  return 'fallback';
}

export interface MetaOutboundDeps {
  metaProvider: MetaProvider;
  cipher: TokenCipher;
  publisher: InboxEventPublisher;
  templates: { reminder: string; review: string };
  logger: Logger;
  now?: () => Date;
}

/**
 * Reminder / engagement delivery through WhatsApp or Instagram. The token is
 * decrypted and the message stored as QUEUED in a short TX, the Graph call runs
 * strictly outside any TX, and the outcome is recorded afterwards (Instagram
 * `is_echo` copies are recognised as ours even before that).
 *
 * `deliver` throws only when the customer provably got nothing, so the caller's
 * BullMQ job may retry. After Meta accepted, or may have accepted, it returns.
 */
export function createMetaOutbound(deps: MetaOutboundDeps) {
  const now = deps.now ?? (() => new Date());
  return {
    async deliver(input: MetaOutboundInput): Promise<MetaOutboundResult> {
      const template =
        input.kind === 'reminder'
          ? deps.templates.reminder
          : input.kind === 'review'
            ? deps.templates.review
            : null;
      const loaded = await withTenantContext(input.tenantId, async (tx) => {
        const connection = await loadActiveMetaConnection(tx, deps.cipher, input.channelType);
        const contact = await tx.contact.findFirst({
          where: { id: input.contactId },
          select: { externalUserId: true },
        });
        const conversation = await tx.conversation.findFirst({
          where: { contactId: input.contactId, isSandbox: false },
          orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
          select: { id: true, lastCustomerMessageAt: true },
        });
        if (connection === null || contact === null) return { fallback: 'not_connected' } as const;
        const route = chooseOutboundRoute({
          channelType: input.channelType,
          lastCustomerMessageAt: conversation?.lastCustomerMessageAt ?? null,
          hasTemplate: template !== null && input.templateParams !== null,
          nowMs: now().getTime(),
        });
        if (route === 'fallback') return { fallback: 'outside_window' } as const;
        const stored =
          conversation === null
            ? null
            : await tx.message.create({
                data: {
                  tenantId: input.tenantId,
                  conversationId: conversation.id,
                  senderType: 'AI',
                  body: input.text,
                  deliveryStatus: 'QUEUED',
                  correlationId: input.correlationId,
                  mediaMetadata: { outboundKind: input.kind, template: route === 'template' },
                },
                select: { id: true, conversationId: true, createdAt: true },
              });
        return { connection, recipientId: contact.externalUserId, route, stored };
      });
      if ('fallback' in loaded) return { delivery: 'fallback', reason: loaded.fallback };

      const { connection, recipientId, route, stored } = loaded;
      const fields = {
        tenantId: input.tenantId,
        kind: input.kind,
        conversationId: stored?.conversationId ?? null,
        correlationId: input.correlationId,
      };
      const delivered: MetaOutboundResult =
        route === 'template'
          ? { delivery: 'whatsapp_template' }
          : { delivery: input.channelType === 'WHATSAPP' ? 'whatsapp' : 'instagram' };
      let externalMessageId: string;
      try {
        if (route === 'template' && template !== null && input.templateParams !== null) {
          ({ externalMessageId } = await deps.metaProvider.sendWhatsAppTemplate(
            {
              phoneNumberId: connection.accountId,
              accessToken: connection.accessToken,
              recipientId,
              templateName: template,
              languageCode: templateLanguageCode(input.locale),
              bodyParams: input.templateParams,
            },
            AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
          ));
        } else {
          ({ externalMessageId } = await deps.metaProvider.sendTextMessage(
            {
              channelType: input.channelType,
              accountId: connection.accountId,
              accessToken: connection.accessToken,
              recipientId,
              text: input.text,
            },
            AbortSignal.timeout(META_HTTP_TIMEOUT_MS),
          ));
        }
      } catch (err: unknown) {
        const metaError = err instanceof MetaProviderError ? err : null;
        const failure = {
          ...fields,
          err: metaError?.toLog() ?? { name: err instanceof Error ? err.name : 'unknown' },
        };
        if (metaError?.notAccepted === true) {
          if (stored !== null) {
            await withTenantContext(input.tenantId, (tx) => discardRejectedMessage(tx, stored.id));
            await deps.publisher.publish(input.tenantId, 'message.created', stored.conversationId);
          }
          // The caller's BullMQ job retries.
          if (metaError.retryable) throw err;
          deps.logger.warn(failure, 'meta outbound rejected; falling back');
          return { delivery: 'fallback', reason: 'send_rejected' };
        }
        deps.logger.warn(failure, 'meta outbound outcome unknown');
        if (stored === null) return { delivery: 'unconfirmed' };
        let unconfirmed = true;
        try {
          unconfirmed = await withTenantContext(input.tenantId, (tx) =>
            markMessageUnconfirmed(tx, stored.id),
          );
        } catch (recordErr: unknown) {
          // Must not throw: the caller would send again. The thread shows the stale row as failed.
          deps.logger.error({ ...fields, err: recordErr }, 'recording a meta outbound failed');
        }
        await deps.publisher.publish(input.tenantId, 'message.created', stored.conversationId);
        // Meta's echo may already have proved the delivery.
        return unconfirmed ? { delivery: 'unconfirmed' } : delivered;
      }

      if (stored !== null) {
        try {
          await withTenantContext(input.tenantId, async (tx) => {
            await lockConversationRow(tx, stored.conversationId);
            await markMessageSent(tx, stored.id, externalMessageId);
            await advanceLastMessageAt(tx, stored.conversationId, stored.createdAt);
          });
        } catch (err: unknown) {
          // Must not throw: Meta accepted the message, a retry would send it again.
          deps.logger.error(
            { alert: AMBIGUOUS_SEND_ALERT, ...fields, err },
            'meta outbound sent but not recorded; not resending',
          );
        }
        await deps.publisher.publish(input.tenantId, 'message.created', stored.conversationId);
      }
      return delivered;
    },
  };
}

export type MetaOutbound = ReturnType<typeof createMetaOutbound>;
