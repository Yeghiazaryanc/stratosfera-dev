import { withTenantContext } from '@stratosfera/db';
import { ErrorResponseSchema, ServicePageSchema, ServiceSchema } from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestFixtures, buildTestApp } from './helpers/test-app';

const app = buildTestApp();
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Member = Awaited<ReturnType<TestFixtures['addMemberAndLogin']>>;

let ownerA: Owner;
let agentA: Member;
let ownerB: Owner;
let serviceBId: string;

const NEW_SERVICE = {
  name: 'Haircut',
  durationMinutes: 45,
  priceMinor: 9_000,
  currency: 'AMD',
};

beforeAll(async () => {
  ownerA = await fixtures.registerOwner(app, 'rbac-a');
  agentA = await fixtures.addMemberAndLogin(app, ownerA.me.tenant.id, 'AGENT', 'rbac-agent');
  ownerB = await fixtures.registerOwner(app, 'rbac-b');
  const created = await ownerB.agent.post('/api/v1/services').send(NEW_SERVICE);
  serviceBId = ServiceSchema.parse(created.body).id;
});

afterAll(async () => {
  await fixtures.cleanup();
});

function expectForbidden(res: { status: number; body: unknown }) {
  expect(res.status).toBe(403);
  expect(ErrorResponseSchema.parse(res.body).error.code).toBe('FORBIDDEN');
}

describe('AGENT role', () => {
  it('can read services, AI config and workspace', async () => {
    await ownerA.agent.post('/api/v1/services').send(NEW_SERVICE).expect(201);
    const services = await agentA.agent.get('/api/v1/services');
    expect(services.status).toBe(200);
    expect(ServicePageSchema.parse(services.body).items).toHaveLength(1);
    expect((await agentA.agent.get('/api/v1/ai-config')).status).toBe(200);
    expect((await agentA.agent.get('/api/v1/workspace')).status).toBe(200);
  });

  it('can use the sandbox', async () => {
    const conv = await agentA.agent.post('/api/v1/sandbox/conversations');
    expect(conv.status).toBe(201);
  });

  it('gets 403 on POST /services, PATCH /ai-config and PATCH /workspace', async () => {
    expectForbidden(await agentA.agent.post('/api/v1/services').send(NEW_SERVICE));
    expectForbidden(await agentA.agent.patch('/api/v1/ai-config').send({ personaName: 'Hacker' }));
    expectForbidden(await agentA.agent.patch('/api/v1/workspace').send({ name: 'Hijacked' }));
  });
});

describe('OWNER services CRUD', () => {
  it('creates, updates, lists (activeOnly) and soft-deactivates a service with audit rows', async () => {
    const created = ServiceSchema.parse(
      (
        await ownerA.agent
          .post('/api/v1/services')
          .send({ ...NEW_SERVICE, name: 'Coloring' })
          .expect(201)
      ).body,
    );
    const updated = await ownerA.agent
      .patch(`/api/v1/services/${created.id}`)
      .send({ priceMinor: 30_000 });
    expect(ServiceSchema.parse(updated.body).priceMinor).toBe(30_000);

    const removed = await ownerA.agent.delete(`/api/v1/services/${created.id}`);
    expect(ServiceSchema.parse(removed.body).isActive).toBe(false);

    const active = ServicePageSchema.parse(
      (await ownerA.agent.get('/api/v1/services?activeOnly=true')).body,
    );
    expect(active.items.some((s) => s.id === created.id)).toBe(false);

    const audit = await withTenantContext(ownerA.me.tenant.id, (tx) =>
      tx.auditLog.findMany({ where: { resourceId: created.id }, orderBy: { createdAt: 'asc' } }),
    );
    expect(audit.map((a) => a.action)).toEqual([
      'service.created',
      'service.updated',
      'service.deactivated',
    ]);
  });

  it('paginates with a capped limit and an opaque cursor', async () => {
    const first = ServicePageSchema.parse(
      (await ownerA.agent.get('/api/v1/services?limit=1')).body,
    );
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = ServicePageSchema.parse(
      (await ownerA.agent.get(`/api/v1/services?limit=1&cursor=${first.nextCursor ?? ''}`)).body,
    );
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect((await ownerA.agent.get('/api/v1/services?limit=101')).status).toBe(400);
  });

  it('rejects invalid payloads with fieldErrors', async () => {
    const res = await ownerA.agent
      .post('/api/v1/services')
      .send({ ...NEW_SERVICE, priceMinor: 12.5, currency: 'BTC' });
    expect(res.status).toBe(400);
    const { fieldErrors } = ErrorResponseSchema.parse(res.body).error;
    expect(Object.keys(fieldErrors ?? {})).toEqual(
      expect.arrayContaining(['priceMinor', 'currency']),
    );
  });
});

describe('cross-tenant isolation (IDOR + RLS)', () => {
  it("returns 404 when Tenant A patches or deletes Tenant B's service, leaving it unchanged", async () => {
    const patch = await ownerA.agent
      .patch(`/api/v1/services/${serviceBId}`)
      .send({ priceMinor: 1 });
    expect(patch.status).toBe(404);
    expect(ErrorResponseSchema.parse(patch.body).error.code).toBe('NOT_FOUND');
    expect((await ownerA.agent.delete(`/api/v1/services/${serviceBId}`)).status).toBe(404);

    const list = ServicePageSchema.parse((await ownerB.agent.get('/api/v1/services')).body);
    expect(list.items.find((s) => s.id === serviceBId)).toMatchObject({
      priceMinor: NEW_SERVICE.priceMinor,
      isActive: true,
    });
  });

  it("never lists another tenant's services", async () => {
    const list = ServicePageSchema.parse((await ownerA.agent.get('/api/v1/services')).body);
    expect(list.items.some((s) => s.id === serviceBId)).toBe(false);
  });
});
