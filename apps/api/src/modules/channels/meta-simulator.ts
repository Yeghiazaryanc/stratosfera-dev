import { randomUUID } from 'node:crypto';
import type { SimulateMetaRequest } from '@stratosfera/shared';
import { MOCK_AUDIO_MEDIA_ID, MOCK_IMAGE_MEDIA_ID } from '../meta/mock-meta-provider';

/**
 * Builds real Meta-shaped webhook bodies for the demo simulator (mock mode
 * only). They go through the exact same signed ingestion pipeline as Meta's.
 */

const DEMO_NAMES = ['Anna', 'Davit', 'Mariam', 'Aram', 'Lilit', 'Narek', 'Ani', 'Tigran', 'Sona'];
const BURST_TEXTS = ['Barev 👋', 'uzum ei grancvel vaxy', 'inchqan e manikyury?'];
const DEFAULT_TEXT = {
  whatsapp_message: 'Barev, inchqan e manikyury?',
  instagram_message: 'Hi! How much is a haircut?',
  coexistence_echo: 'Hello! This is the owner — I will take care of you personally.',
} as const;

export interface SimulationTarget {
  /** Connected WhatsApp phone number id (WhatsApp scenarios). */
  whatsappAccountId: string | null;
  /** Connected Instagram account id (Instagram scenario). */
  instagramAccountId: string | null;
}

/** Demo customer: deterministic per slot (1–9) so threads accumulate in the Inbox. */
export function demoCustomer(slot: number): { waId: string; igsid: string; name: string } {
  return {
    waId: `3749900000${String(slot)}`,
    igsid: `1784100000000000${String(slot)}`,
    name: DEMO_NAMES[(slot - 1) % DEMO_NAMES.length] ?? 'Demo',
  };
}

function waMessagesPayload(
  accountId: string,
  waId: string,
  name: string,
  message: Record<string, unknown>,
): unknown {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'demo-waba',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '37410000000', phone_number_id: accountId },
              contacts: [{ profile: { name }, wa_id: waId }],
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

function nowSeconds(): string {
  return String(Math.floor(Date.now() / 1000));
}

/** Returns one webhook body per simulated delivery (a burst is 3 separate deliveries). */
export function buildSimulationPayloads(
  request: SimulateMetaRequest,
  target: SimulationTarget,
): unknown[] | null {
  const customer = demoCustomer(request.customer);
  switch (request.scenario) {
    case 'whatsapp_message': {
      if (target.whatsappAccountId === null) return null;
      const text = request.text ?? DEFAULT_TEXT.whatsapp_message;
      const lower = text.toLowerCase();
      // `/photo` and `/voice` simulate media through the mock downloader.
      const message =
        lower === '/photo'
          ? {
              type: 'image',
              image: { id: `${MOCK_IMAGE_MEDIA_ID}-${randomUUID()}`, mime_type: 'image/png' },
            }
          : lower === '/voice'
            ? {
                type: 'audio',
                audio: { id: `${MOCK_AUDIO_MEDIA_ID}-${randomUUID()}`, mime_type: 'audio/ogg' },
              }
            : { type: 'text', text: { body: text } };
      return [
        waMessagesPayload(target.whatsappAccountId, customer.waId, customer.name, {
          from: customer.waId,
          id: `wamid.sim-${randomUUID()}`,
          timestamp: nowSeconds(),
          ...message,
        }),
      ];
    }
    case 'whatsapp_burst': {
      const accountId = target.whatsappAccountId;
      if (accountId === null) return null;
      return BURST_TEXTS.map((body) =>
        waMessagesPayload(accountId, customer.waId, customer.name, {
          from: customer.waId,
          id: `wamid.sim-${randomUUID()}`,
          timestamp: nowSeconds(),
          type: 'text',
          text: { body },
        }),
      );
    }
    case 'coexistence_echo': {
      if (target.whatsappAccountId === null) return null;
      return [
        {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: 'demo-waba',
              changes: [
                {
                  field: 'smb_message_echoes',
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: {
                      display_phone_number: '37410000000',
                      phone_number_id: target.whatsappAccountId,
                    },
                    message_echoes: [
                      {
                        from: '37410000000',
                        to: customer.waId,
                        id: `wamid.sim-echo-${randomUUID()}`,
                        timestamp: nowSeconds(),
                        type: 'text',
                        text: { body: request.text ?? DEFAULT_TEXT.coexistence_echo },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ];
    }
    case 'instagram_message': {
      if (target.instagramAccountId === null) return null;
      return [
        {
          object: 'instagram',
          entry: [
            {
              id: target.instagramAccountId,
              time: Date.now(),
              messaging: [
                {
                  sender: { id: customer.igsid },
                  recipient: { id: target.instagramAccountId },
                  timestamp: Date.now(),
                  message: {
                    mid: `igmid.sim-${randomUUID()}`,
                    text: request.text ?? DEFAULT_TEXT.instagram_message,
                  },
                },
              ],
            },
          ],
        },
      ];
    }
  }
}
