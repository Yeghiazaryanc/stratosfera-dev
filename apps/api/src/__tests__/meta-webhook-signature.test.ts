import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { buildSimulationPayloads } from '../modules/channels/meta-simulator';
import { metaInboundJobId, metaInboundJobOptions } from '../modules/meta/meta-inbound-queue';
import { normalizeMetaWebhook } from '../modules/meta/meta-normalizer';
import {
  resolveMetaWebhookSecrets,
  signMetaPayload,
  verifyMetaSignature,
} from '../modules/meta/meta-signature';
import { createMetaWebhookIngestor, createMonotonicClock } from '../modules/meta/meta-webhook';
import { createMetaWebhookRouter } from '../modules/meta/meta-webhook.routes';
import { createRecordingMetaInboundQueue } from './helpers/test-app';

const SECRET = 'meta-app-secret-for-tests';
const logger = createLogger({ level: 'silent' });

describe('verifyMetaSignature (X-Hub-Signature-256 over raw bytes)', () => {
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}', 'utf8');
  const valid = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;

  it('accepts the exact HMAC and the helper signature', () => {
    expect(verifyMetaSignature(body, valid, SECRET)).toBe(true);
    expect(signMetaPayload(body, SECRET)).toBe(valid);
    expect(
      verifyMetaSignature(body, valid.toUpperCase().replace('SHA256=', 'sha256='), SECRET),
    ).toBe(true);
  });

  it('rejects missing, malformed, wrong-secret and tampered signatures', () => {
    expect(verifyMetaSignature(body, undefined, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, '', SECRET)).toBe(false);
    expect(verifyMetaSignature(body, valid.slice('sha256='.length), SECRET)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=deadbeef', SECRET)).toBe(false);
    expect(verifyMetaSignature(body, `sha1=${'0'.repeat(40)}`, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, valid, 'another-secret')).toBe(false);
    const tampered = Buffer.from(body.toString('utf8').replace('[]', '[{}]'), 'utf8');
    expect(verifyMetaSignature(tampered, valid, SECRET)).toBe(false);
  });

  it('is byte-exact: re-serialised JSON with different whitespace does not verify', () => {
    const pretty = Buffer.from(JSON.stringify(JSON.parse(body.toString('utf8')), null, 2), 'utf8');
    expect(verifyMetaSignature(pretty, valid, SECRET)).toBe(false);
  });

  it('derives stable, distinct mock-mode secrets and never skips verification', () => {
    const env = {
      META_PROVIDER: 'mock' as const,
      META_APP_ID: undefined,
      META_APP_SECRET: undefined,
      META_WEBHOOK_VERIFY_TOKEN: undefined,
      JWT_ACCESS_SECRET: 'x'.repeat(48),
    };
    const a = resolveMetaWebhookSecrets(env);
    const b = resolveMetaWebhookSecrets(env);
    expect(a).toEqual(b);
    expect(a.appSecret.length).toBeGreaterThanOrEqual(32);
    expect(a.appSecret).not.toBe(a.verifyToken);
    expect(a.appSecret).not.toContain(env.JWT_ACCESS_SECRET);
  });
});

describe('normalizeMetaWebhook', () => {
  it('normalizes WhatsApp text, image and audio messages and ignores statuses', () => {
    const { events, skipped } = normalizeMetaWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '37410000000', phone_number_id: 'pn-1' },
                contacts: [{ profile: { name: 'Anna' }, wa_id: '37499000001' }],
                messages: [
                  {
                    from: '37499000001',
                    id: 'wamid.1',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Barev' },
                  },
                  {
                    from: '37499000001',
                    id: 'wamid.2',
                    timestamp: '1700000001',
                    type: 'image',
                    image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'this one' },
                  },
                  {
                    from: '37499000001',
                    id: 'wamid.3',
                    timestamp: '1700000002',
                    type: 'audio',
                    audio: { id: 'media-2' },
                  },
                ],
                statuses: [{ id: 'wamid.x', status: 'delivered' }],
              },
            },
          ],
        },
      ],
    });
    expect(skipped).toBe(0);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      kind: 'customer_message',
      channelType: 'WHATSAPP',
      accountId: 'pn-1',
      externalMessageId: 'wamid.1',
      from: '37499000001',
      profileName: 'Anna',
      contentType: 'TEXT',
      text: 'Barev',
    });
    expect(events[1]).toMatchObject({
      contentType: 'IMAGE',
      text: 'this one',
      media: { source: 'id', mediaId: 'media-1' },
    });
    expect(events[2]).toMatchObject({
      contentType: 'AUDIO',
      media: { source: 'id', mediaId: 'media-2' },
    });
  });

  it('normalizes Coexistence smb_message_echoes as echo events', () => {
    const { events } = normalizeMetaWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-1',
          changes: [
            {
              field: 'smb_message_echoes',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '37410000000', phone_number_id: 'pn-1' },
                message_echoes: [
                  {
                    from: '37410000000',
                    to: '37499000001',
                    id: 'wamid.echo',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Owner here' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'echo',
        channelType: 'WHATSAPP',
        accountId: 'pn-1',
        recipientId: '37499000001',
        externalMessageId: 'wamid.echo',
        text: 'Owner here',
      }),
    ]);
  });

  it('normalizes Instagram DMs and is_echo, and skips deleted / unknown shapes', () => {
    const { events, skipped } = normalizeMetaWebhook({
      object: 'instagram',
      entry: [
        {
          id: 'ig-1',
          time: 1,
          messaging: [
            {
              sender: { id: 'u-1' },
              recipient: { id: 'ig-1' },
              timestamp: 1700000000000,
              message: { mid: 'm-1', text: 'Hi' },
            },
            {
              sender: { id: 'ig-1' },
              recipient: { id: 'u-1' },
              timestamp: 1700000000001,
              message: { mid: 'm-2', text: 'Hello from the app', is_echo: true },
            },
            {
              sender: { id: 'u-1' },
              recipient: { id: 'ig-1' },
              timestamp: 1700000000002,
              message: { mid: 'm-3', is_deleted: true },
            },
            {
              sender: { id: 'u-1' },
              recipient: { id: 'ig-1' },
              timestamp: 1700000000003,
              message: {
                mid: 'm-4',
                attachments: [{ type: 'image', payload: { url: 'https://lookaside.fbsbx.com/x' } }],
              },
            },
          ],
        },
      ],
    });
    expect(events.map((e) => [e.kind, e.externalMessageId])).toEqual([
      ['customer_message', 'm-1'],
      ['echo', 'm-2'],
      ['customer_message', 'm-4'],
    ]);
    expect(events[1]).toMatchObject({ recipientId: 'u-1', accountId: 'ig-1' });
    expect(events[2]).toMatchObject({
      contentType: 'IMAGE',
      media: { source: 'url', url: 'https://lookaside.fbsbx.com/x' },
    });
    expect(skipped).toBeGreaterThanOrEqual(1);
  });

  it('returns nothing for unrelated objects', () => {
    expect(normalizeMetaWebhook({ object: 'page', entry: [] }).events).toEqual([]);
    expect(normalizeMetaWebhook('nope').events).toEqual([]);
  });

  it('builds simulator payloads that normalize like real Meta deliveries', () => {
    const target = { whatsappAccountId: 'pn-9', instagramAccountId: 'ig-9' };
    const burst = buildSimulationPayloads({ scenario: 'whatsapp_burst', customer: 2 }, target);
    expect(burst).toHaveLength(3);
    const all = (burst ?? []).flatMap((p) => normalizeMetaWebhook(p).events);
    expect(all.every((e) => e.kind === 'customer_message' && e.accountId === 'pn-9')).toBe(true);
    const echo = buildSimulationPayloads({ scenario: 'coexistence_echo', customer: 2 }, target);
    expect(normalizeMetaWebhook(echo?.[0]).events[0]?.kind).toBe('echo');
    expect(
      buildSimulationPayloads(
        { scenario: 'instagram_message', customer: 1 },
        { ...target, instagramAccountId: null },
      ),
    ).toBeNull();
  });
});

describe('meta-inbound job identity', () => {
  it('derives deterministic BullMQ-safe job ids and delays echoes', () => {
    const { events } = normalizeMetaWebhook(
      buildSimulationPayloads(
        { scenario: 'coexistence_echo', customer: 1 },
        {
          whatsappAccountId: 'pn-1',
          instagramAccountId: null,
        },
      )?.[0],
    );
    const echo = events[0];
    if (echo === undefined) throw new Error('expected an echo');
    const id = metaInboundJobId(echo);
    expect(id).toBe(metaInboundJobId(echo));
    expect(id).toMatch(/^mi-[0-9a-f]{40}$/u);
    expect(metaInboundJobOptions(echo).delay).toBe(5000);
  });
});

describe('createMonotonicClock', () => {
  it('never repeats or goes backwards, even when the wall clock does', () => {
    const wall = [1_000, 1_000, 1_000, 999, 2_000];
    const clock = createMonotonicClock(() => wall.shift() ?? 0);
    expect([clock(), clock(), clock(), clock(), clock()].map((d) => d.getTime())).toEqual([
      1_000, 1_001, 1_002, 1_003, 2_000,
    ]);
  });
});

describe('Meta webhook routes', () => {
  function buildApp() {
    const queue = createRecordingMetaInboundQueue();
    const app = express();
    app.use(
      '/webhooks/meta',
      createMetaWebhookRouter({
        verifyToken: 'verify-me',
        ingestor: createMetaWebhookIngestor({ appSecret: SECRET, queue, logger }),
        logger,
      }),
    );
    return { app, queue };
  }

  it('answers the subscription challenge only for the right verify token', async () => {
    const { app } = buildApp();
    const ok = await request(app).get('/webhooks/meta').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'verify-me',
      'hub.challenge': '12345',
    });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('12345');
    const bad = await request(app)
      .get('/webhooks/meta')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '12345' });
    expect(bad.status).toBe(403);
    expect(bad.text).not.toContain('12345');
  });

  it('rejects unsigned / badly signed posts with 401 and enqueues nothing', async () => {
    const { app, queue } = buildApp();
    const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const unsigned = await request(app)
      .post('/webhooks/meta')
      .set('content-type', 'application/json')
      .send(payload);
    expect(unsigned.status).toBe(401);
    const wrong = await request(app)
      .post('/webhooks/meta')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', signMetaPayload(payload, 'other'))
      .send(payload);
    expect(wrong.status).toBe(401);
    expect(queue.payloads).toHaveLength(0);
  });

  it('accepts a signed post, enqueues normalized events and returns 200 immediately', async () => {
    const { app, queue } = buildApp();
    const payloads = buildSimulationPayloads(
      { scenario: 'whatsapp_message', customer: 1, text: 'Barev' },
      {
        whatsappAccountId: 'pn-1',
        instagramAccountId: null,
      },
    );
    const raw = JSON.stringify(payloads?.[0]);
    const res = await request(app)
      .post('/webhooks/meta')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', signMetaPayload(raw, SECRET))
      .set('x-correlation-id', 'corr-meta-1')
      .send(raw);
    expect(res.status).toBe(200);
    expect(queue.payloads).toHaveLength(1);
    expect(queue.payloads[0]).toMatchObject({
      event: { kind: 'customer_message', text: 'Barev', accountId: 'pn-1' },
    });
  });
});
