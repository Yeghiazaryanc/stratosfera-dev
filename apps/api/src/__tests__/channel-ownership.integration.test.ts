import { randomInt } from 'node:crypto';
import { resolveChannelConnectionTenant, withTenantContext } from '@stratosfera/db';
import { ErrorResponseSchema } from '@stratosfera/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MetaProviderError } from '../modules/meta/meta-provider';
import { MockMetaProvider } from '../modules/meta/mock-meta-provider';
import { TestFixtures, buildTestApp, createCapturingLogger } from './helpers/test-app';

const meta = new MockMetaProvider();
const { logger, output } = createCapturingLogger();
const app = buildTestApp({ metaProvider: meta, logger });
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let a: Owner;
let b: Owner;

beforeAll(async () => {
  a = await fixtures.registerOwner(app, 'own-a');
  b = await fixtures.registerOwner(app, 'own-b');
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(async () => {
  meta.subscribedWabas.length = 0;
  meta.foreignAccountIds.clear();
  for (const owner of [a, b]) {
    await withTenantContext(owner.me.tenant.id, (tx) => tx.channelConnection.deleteMany({}));
  }
});

const TOKEN = 'EAAG-ownership-secret-token-01';
const metaId = () => `1${String(randomInt(1e12)).padStart(12, '0')}`;

const connect = async (owner: Owner, phoneNumberId: string, wabaId = metaId()) =>
  owner.agent
    .post('/api/v1/channels/meta/whatsapp/connect')
    .send({ method: 'manual', accessToken: TOKEN, wabaId, phoneNumberId, coexistence: false });

const disconnect = async (owner: Owner) => owner.agent.post('/api/v1/channels/WHATSAPP/disconnect');

/** Every WhatsApp row of the tenant, oldest first. */
const rowsOf = (owner: Owner) =>
  withTenantContext(owner.me.tenant.id, (tx) =>
    tx.channelConnection.findMany({ where: { type: 'WHATSAPP' }, orderBy: { createdAt: 'asc' } }),
  );

describe('connecting an account proves its ownership first', () => {
  it('rejects a phone number the token cannot manage, before claiming or subscribing', async () => {
    const phone = metaId();
    meta.foreignAccountIds.add(phone);
    const res = await connect(a, phone);
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    expect(await rowsOf(a)).toEqual([]);
    expect(meta.subscribedWabas).toEqual([]);
  });

  it('applies the same check to Embedded Signup, whose ids come from the browser', async () => {
    const phoneNumberId = metaId();
    meta.foreignAccountIds.add(phoneNumberId);
    const res = await a.agent.post('/api/v1/channels/meta/whatsapp/connect').send({
      method: 'embedded_signup',
      code: 'signup-code-0123456789',
      wabaId: metaId(),
      phoneNumberId,
      coexistence: false,
    });
    expect(res.status).toBe(400);
    expect(ErrorResponseSchema.parse(res.body).error.message).toContain('Meta rejected');
    expect(await rowsOf(a)).toEqual([]);
  });

  it('rejects an Instagram account the token does not belong to', async () => {
    const igAccountId = metaId();
    meta.foreignAccountIds.add(igAccountId);
    const body = { method: 'manual', accessToken: TOKEN, igAccountId, pageId: metaId() };
    const send = () => a.agent.post('/api/v1/channels/meta/instagram/connect').send(body);
    expect((await send()).status).toBe(400);
    meta.foreignAccountIds.clear();
    expect((await send()).status).toBe(200);
  });
});

describe('claiming an account', () => {
  it('lets exactly one of two tenants win a race, and only the winner subscribes', async () => {
    const phone = metaId();
    const wabas = [metaId(), metaId()];
    const results = await Promise.all([connect(a, phone, wabas[0]), connect(b, phone, wabas[1])]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results[0].status === 200 ? 0 : 1;
    expect(meta.subscribedWabas).toEqual([wabas[winner]]);
    expect(await rowsOf(winner === 0 ? b : a)).toEqual([]);
  });

  it('accepts a double submit of the same tenant', async () => {
    const phone = metaId();
    const results = await Promise.all([connect(a, phone), connect(a, phone), connect(a, phone)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const rows = await rowsOf(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('CONNECTED');
  });

  it('leaves one connection when a tenant connects several numbers in parallel', async () => {
    // Repeated: a single round does not hit every interleaving.
    for (let round = 0; round < 10; round += 1) {
      const phones = [metaId(), metaId(), metaId()];
      const results = await Promise.all(phones.map((phone) => connect(a, phone)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      const holding = (await rowsOf(a)).filter((r) => !r.externalAccountId.startsWith('released:'));
      expect(holding).toHaveLength(1);
      expect(holding[0]?.status).toBe('CONNECTED');
    }
  });

  it.each([
    ['a rejection', new MetaProviderError('auth', 'expired'), 400],
    ['an outage', new MetaProviderError('timeout', 'timeout'), 503],
    ['an unexpected error', new Error('boom'), 500],
  ])('drops the reservation on %s and keeps the old connection', async (_name, error, status) => {
    const [current, next] = [metaId(), metaId()];
    await connect(a, current);
    const before = await rowsOf(a);

    meta.failNextSubscribeWith = error;
    expect((await connect(a, next)).status).toBe(status);
    expect(await rowsOf(a)).toEqual(before);
    // The number is free for its owner.
    expect((await connect(b, next)).status).toBe(200);
  });

  it('keeps an existing connection when its own reconnect fails', async () => {
    const phone = metaId();
    await connect(a, phone);
    const before = await rowsOf(a);
    meta.failNextSubscribeWith = new MetaProviderError('timeout', 'timeout');
    expect((await connect(a, phone)).status).toBe(503);
    expect(await rowsOf(a)).toEqual(before);
  });

  it('records whether a connect was a reconnect', async () => {
    const phone = metaId();
    await connect(a, phone);
    await connect(a, phone);
    const [row] = await rowsOf(a);
    const audits = await withTenantContext(a.me.tenant.id, (tx) =>
      tx.auditLog.findMany({
        where: { action: 'channel.connected', resourceId: row?.id ?? null },
        orderBy: { createdAt: 'asc' },
        select: { metadata: true },
      }),
    );
    expect(audits.map((entry) => entry.metadata)).toMatchObject([
      { reconnected: false },
      { reconnected: true },
    ]);
  });
});

describe('releasing an account', () => {
  const STATUSES = ['CONNECTED', 'TOKEN_EXPIRED', 'ERROR', 'REVOKED', 'DISCONNECTED'] as const;

  const seed = (owner: Owner) =>
    withTenantContext(owner.me.tenant.id, async (tx) => {
      const seeded: { id: string; phone: string }[] = [];
      for (const status of STATUSES) {
        const phone = metaId();
        const { id } = await tx.channelConnection.create({
          data: {
            tenantId: owner.me.tenant.id,
            type: 'WHATSAPP',
            status,
            externalAccountId: phone,
            encryptedCredentials: 'ciphertext',
          },
        });
        seeded.push({ id, phone });
      }
      return seeded;
    });

  async function expectReleased(owner: Owner, seeded: { id: string }[]) {
    const rows = await rowsOf(owner);
    for (const { id } of seeded) {
      expect(rows.find((r) => r.id === id)).toMatchObject({
        status: 'DISCONNECTED',
        encryptedCredentials: null,
        externalAccountId: `released:${id}`,
      });
    }
  }

  it('switching numbers releases every other row, whatever its status, but not the new one', async () => {
    const seeded = await seed(a);
    const phone = metaId();
    expect((await connect(a, phone)).status).toBe(200);
    await expectReleased(a, seeded);
    const live = (await rowsOf(a)).filter((r) => r.externalAccountId === phone);
    expect(live).toHaveLength(1);
    expect(live[0]?.status).toBe('CONNECTED');
  });

  it('reconnecting an old number keeps its row and releases the others', async () => {
    const seeded = await seed(a);
    const target = seeded.at(-1);
    if (target === undefined) throw new Error('nothing seeded');
    expect((await connect(a, target.phone)).status).toBe(200);
    await expectReleased(a, seeded.slice(0, -1));
    expect((await rowsOf(a)).find((r) => r.id === target.id)).toMatchObject({
      status: 'CONNECTED',
      externalAccountId: target.phone,
    });
  });

  it('disconnect releases claims of every status, once', async () => {
    const seeded = await seed(a);
    expect((await disconnect(a)).status).toBe(204);
    await expectReleased(a, seeded);
    expect((await disconnect(a)).status).toBe(404);
  });

  it('hands the number over: the next tenant connects it and receives its webhooks', async () => {
    const phone = metaId();
    await connect(a, phone);
    expect((await connect(b, phone)).status).toBe(409);
    expect((await disconnect(a)).status).toBe(204);
    expect(await resolveChannelConnectionTenant('WHATSAPP', phone)).toBeNull();

    expect((await connect(b, phone)).status).toBe(200);
    const [row] = await rowsOf(b);
    expect(await resolveChannelConnectionTenant('WHATSAPP', phone)).toEqual({
      tenantId: b.me.tenant.id,
      connectionId: row?.id,
      status: 'CONNECTED',
    });
    // Each tenant sees and changes only its own rows.
    expect((await rowsOf(a)).map((r) => r.externalAccountId)).not.toContain(phone);
    expect((await disconnect(a)).status).toBe(404);
    expect((await rowsOf(b))[0]?.status).toBe('CONNECTED');
  });
});

it('never logs an access token', () => {
  expect(output()).toContain('channel connected');
  expect(output()).not.toContain(TOKEN);
});
