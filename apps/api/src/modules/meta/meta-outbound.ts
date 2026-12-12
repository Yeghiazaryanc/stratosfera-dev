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
import { META_HTTP_TIMEOUT_MS, type MetaProvider, MetaProviderError } from './meta-provider';

export type OutboundKind = 'reminder' | 'follow_up' | 'review';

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
 * decrypted in a short TX, the Graph call runs strictly outside any TX, and
 * the sent message is stored with its `externalMessageId` afterwards (so
 * Instagram `is_echo` copies of it are recognised as ours).
 */
export function createMetaOutbound(deps: MetaOutboundDeps) {
  const now = deps.now ?? (() => new Date());
  return {
    async deliver(input: MetaOutboundInput): Promise<MetaOutboundResult> {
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
        return { connection, contact, conversation };
      });
      if (loaded.connection === null || loaded.contact === null) {
        return { delivery: 'fallback', reason: 'not_connected' };
      }
      const template =
        input.kind === 'reminder'
          ? deps.templates.reminder
          : input.kind === 'review'
            ? deps.templates.review
            : null;
      const route = chooseOutboundRoute({
        channelType: input.channelType,
        lastCustomerMessageAt: loaded.conversation?.lastCustomerMessageAt ?? null,
        hasTemplate: template !== null && input.templateParams !== null,
        nowMs: now().getTime(),
      });
      if (route === 'fallback') return { delivery: 'fallback', reason: 'outside_window' };

      const { connection } = loaded;
      const recipientId = loaded.contact.externalUserId;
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
        if (err instanceof MetaProviderError && !err.retryable) {
          deps.logger.warn(
            {
              tenantId: input.tenantId,
              kind: input.kind,
              correlationId: input.correlationId,
              err: err.toLog(),
            },
            'meta outbound rejected; falling back',
          );
          return { delivery: 'fallback', reason: 'send_rejected' };
        }
        // Retryable: the caller's BullMQ job retries.
        throw err;
      }

      const conversationId = loaded.conversation?.id ?? null;
      if (conversationId !== null) {
        await withTenantContext(input.tenantId, async (tx) => {
          const message = await tx.message.create({
            data: {
              tenantId: input.tenantId,
              conversationId,
              senderType: 'AI',
              body: input.text,
              externalMessageId,
              deliveryStatus: 'SENT',
              correlationId: input.correlationId,
              mediaMetadata: { outboundKind: input.kind, template: route === 'template' },
            },
            select: { createdAt: true },
          });
          await tx.conversation.update({
            where: { id: conversationId },
            data: { lastMessageAt: message.createdAt },
          });
        });
        await deps.publisher.publish(input.tenantId, 'message.created', conversationId);
      }
      if (route === 'template') return { delivery: 'whatsapp_template' };
      return { delivery: input.channelType === 'WHATSAPP' ? 'whatsapp' : 'instagram' };
    },
  };
}

export type MetaOutbound = ReturnType<typeof createMetaOutbound>;
