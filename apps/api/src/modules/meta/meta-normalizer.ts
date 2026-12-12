import type {
  MetaInboundContentType,
  MetaInboundMedia,
  NormalizedMetaEvent,
} from '@stratosfera/shared';
import { z } from 'zod';

/**
 * Pure Meta webhook → `NormalizedMetaEvent[]` mapping (no I/O). Unknown or
 * unsupported entries (delivery statuses, reactions, reads, deletions…) are
 * skipped and only counted, never thrown: Meta must always get its fast 200.
 */

const TEXT_MAX = 8_000;

const WaMediaSchema = z.object({ id: z.string().min(1), caption: z.string().optional() });

const WaMessageSchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d{1,12}$/u),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  image: WaMediaSchema.optional(),
  audio: WaMediaSchema.optional(),
  button: z.object({ text: z.string() }).optional(),
  interactive: z
    .object({
      button_reply: z.object({ title: z.string() }).optional(),
      list_reply: z.object({ title: z.string() }).optional(),
    })
    .optional(),
});
type WaMessage = z.infer<typeof WaMessageSchema>;

const WaInboundSchema = WaMessageSchema.extend({ from: z.string().min(1) });
const WaEchoSchema = WaMessageSchema.extend({ to: z.string().min(1) });

const WaValueSchema = z.object({
  metadata: z.object({ phone_number_id: z.string().min(1) }),
  contacts: z
    .array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string() }).optional() }))
    .optional(),
  messages: z.array(z.unknown()).optional(),
  message_echoes: z.array(z.unknown()).optional(),
});

const WaPayloadSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});

const IgEventSchema = z.object({
  sender: z.object({ id: z.string().min(1) }),
  recipient: z.object({ id: z.string().min(1) }),
  timestamp: z.number().int().nonnegative(),
  message: z.object({
    mid: z.string().min(1),
    text: z.string().optional(),
    is_echo: z.boolean().optional(),
    is_deleted: z.boolean().optional(),
    is_unsupported: z.boolean().optional(),
    attachments: z
      .array(z.object({ type: z.string(), payload: z.object({ url: z.string() }).optional() }))
      .optional(),
  }),
});

const IgPayloadSchema = z.object({
  object: z.literal('instagram'),
  entry: z.array(z.object({ id: z.string().min(1), messaging: z.array(z.unknown()).optional() })),
});

export interface NormalizedWebhook {
  events: NormalizedMetaEvent[];
  skipped: number;
}

function clip(text: string): string {
  return Array.from(text).slice(0, TEXT_MAX).join('');
}

function waContent(
  msg: WaMessage,
): { contentType: MetaInboundContentType; text: string; media: MetaInboundMedia | null } | null {
  switch (msg.type) {
    case 'text':
      return msg.text === undefined
        ? null
        : { contentType: 'TEXT', text: msg.text.body, media: null };
    case 'image':
      return msg.image === undefined
        ? null
        : {
            contentType: 'IMAGE',
            text: msg.image.caption ?? '',
            media: { source: 'id', mediaId: msg.image.id },
          };
    case 'audio':
      return msg.audio === undefined
        ? null
        : { contentType: 'AUDIO', text: '', media: { source: 'id', mediaId: msg.audio.id } };
    case 'button':
      return msg.button === undefined
        ? null
        : { contentType: 'TEXT', text: msg.button.text, media: null };
    case 'interactive': {
      const title = msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title;
      return title === undefined ? null : { contentType: 'TEXT', text: title, media: null };
    }
    default:
      return null;
  }
}

function secondsToIso(seconds: string): string {
  return new Date(Number(seconds) * 1000).toISOString();
}

function normalizeWhatsApp(payload: z.infer<typeof WaPayloadSchema>): NormalizedWebhook {
  const events: NormalizedMetaEvent[] = [];
  let skipped = 0;
  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      if (change.field !== 'messages' && change.field !== 'smb_message_echoes') {
        skipped += 1;
        continue;
      }
      const value = WaValueSchema.safeParse(change.value);
      if (!value.success) {
        skipped += 1;
        continue;
      }
      const accountId = value.data.metadata.phone_number_id;
      const names = new Map(
        (value.data.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null] as const),
      );
      for (const raw of value.data.messages ?? []) {
        const msg = WaInboundSchema.safeParse(raw);
        const content = msg.success ? waContent(msg.data) : null;
        if (!msg.success || content === null) {
          skipped += 1;
          continue;
        }
        events.push({
          kind: 'customer_message',
          channelType: 'WHATSAPP',
          accountId,
          externalMessageId: msg.data.id,
          timestamp: secondsToIso(msg.data.timestamp),
          contentType: content.contentType,
          text: clip(content.text),
          from: msg.data.from,
          profileName: names.get(msg.data.from) ?? null,
          media: content.media,
        });
      }
      // Coexistence: messages the business sent from the WhatsApp Business App.
      for (const raw of value.data.message_echoes ?? []) {
        const msg = WaEchoSchema.safeParse(raw);
        const content = msg.success ? waContent(msg.data) : null;
        if (!msg.success || content === null) {
          skipped += 1;
          continue;
        }
        events.push({
          kind: 'echo',
          channelType: 'WHATSAPP',
          accountId,
          externalMessageId: msg.data.id,
          timestamp: secondsToIso(msg.data.timestamp),
          contentType: content.contentType,
          text: clip(content.text === '' ? `[${content.contentType.toLowerCase()}]` : content.text),
          recipientId: msg.data.to,
        });
      }
    }
  }
  return { events, skipped };
}

function igContent(
  message: z.infer<typeof IgEventSchema>['message'],
): { contentType: MetaInboundContentType; text: string; media: MetaInboundMedia | null } | null {
  const attachment = message.attachments?.find(
    (a) => (a.type === 'image' || a.type === 'audio') && a.payload !== undefined,
  );
  if (attachment?.payload !== undefined) {
    return {
      contentType: attachment.type === 'image' ? 'IMAGE' : 'AUDIO',
      text: message.text ?? '',
      media: { source: 'url', url: attachment.payload.url },
    };
  }
  if (message.text === undefined || message.text === '') return null;
  return { contentType: 'TEXT', text: message.text, media: null };
}

function normalizeInstagram(payload: z.infer<typeof IgPayloadSchema>): NormalizedWebhook {
  const events: NormalizedMetaEvent[] = [];
  let skipped = 0;
  for (const entry of payload.entry) {
    for (const raw of entry.messaging ?? []) {
      const parsed = IgEventSchema.safeParse(raw);
      if (!parsed.success || parsed.data.message.is_deleted === true) {
        skipped += 1;
        continue;
      }
      const { sender, recipient, message, timestamp } = parsed.data;
      const content = igContent(message);
      if (content === null) {
        skipped += 1;
        continue;
      }
      const base = {
        channelType: 'INSTAGRAM' as const,
        accountId: entry.id,
        externalMessageId: message.mid,
        timestamp: new Date(timestamp).toISOString(),
        contentType: content.contentType,
      };
      if (message.is_echo === true) {
        events.push({
          kind: 'echo',
          ...base,
          text: clip(content.text === '' ? `[${content.contentType.toLowerCase()}]` : content.text),
          recipientId: recipient.id,
        });
      } else {
        events.push({
          kind: 'customer_message',
          ...base,
          text: clip(content.text),
          from: sender.id,
          profileName: null,
          media: content.media,
        });
      }
    }
  }
  return { events, skipped };
}

export function normalizeMetaWebhook(payload: unknown): NormalizedWebhook {
  const wa = WaPayloadSchema.safeParse(payload);
  if (wa.success) return normalizeWhatsApp(wa.data);
  const ig = IgPayloadSchema.safeParse(payload);
  if (ig.success) return normalizeInstagram(ig.data);
  return { events: [], skipped: 1 };
}
