import {
  DashboardSummaryResponseSchema,
  ErrorResponseSchema,
  ServiceSchema,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pricePatch } from '../modules/services/services.service';
import { TestFixtures, buildTestApp } from './helpers/test-app';

const app = buildTestApp();
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;

async function create(body: Record<string, unknown>) {
  return owner.agent
    .post('/api/v1/services')
    .send({ name: `Svc ${String(Math.random())}`, durationMinutes: 30, currency: 'AMD', ...body });
}

async function patch(id: string, body: Record<string, unknown>) {
  const res = await owner.agent.patch(`/api/v1/services/${id}`).send(body).expect(200);
  return ServiceSchema.parse(res.body);
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'price-status-crud');
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('service price status', () => {
  it('defaults to SET and rejects an amount on FREE / UNSET', async () => {
    const set = ServiceSchema.parse((await create({ priceMinor: 5_000 })).body);
    expect(set.priceStatus).toBe('SET');
    for (const priceStatus of ['FREE', 'UNSET']) {
      const res = await create({ priceMinor: 5_000, priceStatus });
      expect(res.status).toBe(400);
      expect(ErrorResponseSchema.parse(res.body).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('a 0 patch never silently flips UNSET / FREE to SET; a positive amount does', async () => {
    const unset = ServiceSchema.parse(
      (await create({ priceMinor: 0, priceStatus: 'UNSET' }).then((r) => r)).body,
    );
    expect(unset).toMatchObject({ priceStatus: 'UNSET', priceMinor: 0 });
    expect(await patch(unset.id, { priceMinor: 0 })).toMatchObject({ priceStatus: 'UNSET' });
    expect(await patch(unset.id, { priceMinor: 12_000 })).toMatchObject({
      priceStatus: 'SET',
      priceMinor: 12_000,
    });
    expect(await patch(unset.id, { priceStatus: 'FREE' })).toMatchObject({
      priceStatus: 'FREE',
      priceMinor: 0,
    });
    expect(await patch(unset.id, { priceMinor: 0 })).toMatchObject({ priceStatus: 'FREE' });
  });

  it('pricePatch maps every PATCH shape', () => {
    expect(pricePatch({})).toEqual({});
    expect(pricePatch({ priceMinor: 0 })).toEqual({ priceMinor: 0 });
    expect(pricePatch({ priceMinor: 100 })).toEqual({ priceMinor: 100, priceStatus: 'SET' });
    expect(pricePatch({ priceStatus: 'UNSET' })).toEqual({ priceStatus: 'UNSET', priceMinor: 0 });
    expect(pricePatch({ priceStatus: 'SET' })).toEqual({ priceStatus: 'SET' });
  });
});

describe('dashboard average price', () => {
  it('ignores FREE / UNSET services and is null without any SET service', async () => {
    const fresh = await fixtures.registerOwner(app, 'price-status-avg');
    const post = (body: Record<string, unknown>) =>
      fresh.agent
        .post('/api/v1/services')
        .send({ name: String(Math.random()), durationMinutes: 30, currency: 'AMD', ...body })
        .expect(201);
    const avg = async () =>
      DashboardSummaryResponseSchema.parse(
        (await fresh.agent.get('/api/v1/dashboard/summary').expect(200)).body,
      ).averageServicePriceMinor;

    await post({ priceMinor: 0, priceStatus: 'UNSET' });
    await post({ priceMinor: 0, priceStatus: 'FREE' });
    expect(await avg()).toBeNull();
    await post({ priceMinor: 10_000 });
    expect(await avg()).toBe(10_000);
  });
});
