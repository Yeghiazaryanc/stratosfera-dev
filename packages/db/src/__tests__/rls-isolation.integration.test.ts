import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listDueAiTurns } from '../ai-turn-resolver';
import { listDueCalendarSyncs } from '../calendar-sync-resolver';
import { resolveChannelConnectionTenant } from '../channel-resolver';
import { resolveSubscriptionTenantByPaddle } from '../subscription-resolver';
import { listWeeklyWinCandidates } from '../weekly-win-resolver';
import { disconnectPrisma, prisma } from '../client';
import { isUniqueViolationOnModel } from '../errors';
import { runInDbContext, withTenantContext } from '../tenant-context';

/**
 * Runs against DATABASE_URL (stratosfera_app: NOSUPERUSER, NOBYPASSRLS).
 * Seeding happens inside each tenant's own context — the test never bypasses RLS.
 */

interface SeededTenant {
  id: string;
  contactIds: string[];
  serviceIds: string[];
}

const CONTACTS_PER_TENANT = 3;
const SERVICES_PER_TENANT = 2;

async function seedTenant(label: string): Promise<SeededTenant> {
  const id = randomUUID();
  return withTenantContext(id, async (tx) => {
    await tx.tenant.create({
      data: { id, name: `RLS Test ${label}`, slug: `rls-test-${label.toLowerCase()}-${id}` },
    });
    const contactIds: string[] = [];
    for (let i = 0; i < CONTACTS_PER_TENANT; i += 1) {
      const contact = await tx.contact.create({
        data: {
          tenantId: id,
          channelType: 'SANDBOX',
          externalUserId: `${label}-contact-${String(i)}`,
          displayName: `${label} Contact ${String(i)}`,
        },
      });
      contactIds.push(contact.id);
    }
    const serviceIds: string[] = [];
    for (let i = 0; i < SERVICES_PER_TENANT; i += 1) {
      const service = await tx.service.create({
        data: {
          tenantId: id,
          name: `${label} Service ${String(i)}`,
          durationMinutes: 60,
          priceMinor: 1_000_000,
        },
      });
      serviceIds.push(service.id);
    }
    return { id, contactIds, serviceIds };
  });
}

async function deleteTenant(tenantId: string): Promise<void> {
  // ON DELETE CASCADE removes contacts, services and bookings.
  await withTenantContext(tenantId, (tx) => tx.tenant.delete({ where: { id: tenantId } }));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

describe('RLS tenant isolation (stratosfera_app role)', () => {
  let tenantA: SeededTenant;
  let tenantB: SeededTenant;

  beforeAll(async () => {
    const [role] = await prisma.$queryRaw<
      { current_user: string; rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`;
    // Guard: the suite is meaningless if run as a role that bypasses RLS.
    expect(role).toEqual({ current_user: 'stratosfera_app', rolsuper: false, rolbypassrls: false });

    tenantA = await seedTenant('A');
    tenantB = await seedTenant('B');
  });

  afterAll(async () => {
    await deleteTenant(tenantA.id);
    await deleteTenant(tenantB.id);
    await disconnectPrisma();
  });

  it('1. fails closed: querying contacts without tenant context returns 0 rows', async () => {
    const contacts = await prisma.contact.findMany({
      where: { tenantId: { in: [tenantA.id, tenantB.id] } },
    });
    expect(contacts).toHaveLength(0);

    const total = await prisma.contact.count();
    expect(total).toBe(0);
  });

  it("2. returns ONLY Tenant A's rows inside withTenantContext(tenantA)", async () => {
    const { contacts, services } = await withTenantContext(tenantA.id, async (tx) => ({
      // Deliberately no tenantId filter: RLS alone must scope the results.
      contacts: await tx.contact.findMany(),
      services: await tx.service.findMany(),
    }));

    expect(contacts.map((c) => c.id).sort()).toEqual([...tenantA.contactIds].sort());
    expect(services.map((s) => s.id).sort()).toEqual([...tenantA.serviceIds].sort());
    expect(contacts.every((c) => c.tenantId === tenantA.id)).toBe(true);
    expect(services.every((s) => s.tenantId === tenantA.id)).toBe(true);
  });

  it("3. rejects INSERT of a Tenant B contact while in Tenant A's context (RLS WITH CHECK)", async () => {
    const attempt = withTenantContext(tenantA.id, (tx) =>
      tx.contact.create({
        data: { tenantId: tenantB.id, channelType: 'SANDBOX', externalUserId: 'cross-tenant' },
      }),
    );

    await expect(attempt).rejects.toSatisfy(
      (err: unknown) =>
        // SQLSTATE 42501 insufficient_privilege, raised by the RLS WITH CHECK clause.
        errorMessage(err).includes('code: "42501"') &&
        /new row violates row-level security policy for table \\?"contacts/.test(errorMessage(err)),
    );

    const leaked = await withTenantContext(tenantB.id, (tx) =>
      tx.contact.count({ where: { externalUserId: 'cross-tenant' } }),
    );
    expect(leaked).toBe(0);
  });

  it('4. 20 concurrent tenant transactions show zero cross-tenant leakage across pooled connections', async () => {
    const PARALLEL = 20;
    const runs = Array.from({ length: PARALLEL }, (_, i) => {
      const expected = i % 2 === 0 ? tenantA : tenantB;
      return withTenantContext(expected.id, async (tx) => {
        const [setting] = await tx.$queryRaw<{ tenant: string }[]>`
          SELECT current_setting('app.current_tenant_id', true) AS tenant FROM pg_sleep(0.01)`;
        const contacts = await tx.contact.findMany({ select: { tenantId: true } });
        const services = await tx.service.findMany({ select: { tenantId: true } });
        return { expected: expected.id, setting: setting?.tenant, contacts, services };
      });
    });

    const results = await Promise.all(runs);

    expect(results).toHaveLength(PARALLEL);
    for (const r of results) {
      expect(r.setting).toBe(r.expected);
      expect(r.contacts).toHaveLength(CONTACTS_PER_TENANT);
      expect(r.services).toHaveLength(SERVICES_PER_TENANT);
      expect(r.contacts.every((c) => c.tenantId === r.expected)).toBe(true);
      expect(r.services.every((s) => s.tenantId === r.expected)).toBe(true);
    }

    // set_config(..., true) is transaction-local: nothing survives on pooled sessions.
    const after = await Promise.all(
      Array.from(
        { length: PARALLEL },
        () =>
          prisma.$queryRaw<{ tenant: string | null }[]>`
          SELECT NULLIF(current_setting('app.current_tenant_id', true), '') AS tenant`,
      ),
    );
    for (const [row] of after) {
      expect(row?.tenant ?? null).toBeNull();
    }
  });

  it('5. rejects overlapping CONFIRMED bookings for the same tenant & booking resource (GiST exclusion)', async () => {
    const contactId = tenantA.contactIds[0];
    const serviceId = tenantA.serviceIds[0];
    if (contactId === undefined || serviceId === undefined) {
      throw new Error('Seed data missing for Tenant A');
    }
    const resourceId = (
      await withTenantContext(tenantA.id, (tx) =>
        tx.bookingResource.create({
          data: { tenantId: tenantA.id, name: 'Chair 1', kind: 'SPECIALIST' },
        }),
      )
    ).id;
    const base = {
      tenantId: tenantA.id,
      contactId,
      serviceId,
      resourceId,
      status: 'CONFIRMED' as const,
    };

    await withTenantContext(tenantA.id, (tx) =>
      tx.booking.create({
        data: {
          ...base,
          startAt: new Date('2030-01-01T10:00:00Z'),
          endAt: new Date('2030-01-01T11:00:00Z'),
          idempotencyKey: randomUUID(),
        },
      }),
    );

    const overlapping = withTenantContext(tenantA.id, (tx) =>
      tx.booking.create({
        data: {
          ...base,
          startAt: new Date('2030-01-01T10:30:00Z'),
          endAt: new Date('2030-01-01T11:30:00Z'),
          idempotencyKey: randomUUID(),
        },
      }),
    );

    await expect(overlapping).rejects.toSatisfy((err: unknown) =>
      errorMessage(err).includes('bookings_no_overlap_confirmed'),
    );

    // Adjacent ('[)' range) bookings are allowed.
    const adjacent = await withTenantContext(tenantA.id, (tx) =>
      tx.booking.create({
        data: {
          ...base,
          startAt: new Date('2030-01-01T11:00:00Z'),
          endAt: new Date('2030-01-01T12:00:00Z'),
          idempotencyKey: randomUUID(),
        },
      }),
    );
    expect(adjacent.tenantId).toBe(tenantA.id);
  });

  it('7. booking_resources has ENABLE + FORCE row-level security and isolates tenants', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'booking_resources'`;
    expect(flags).toEqual({ rls: true, force: true });

    await withTenantContext(tenantB.id, (tx) =>
      tx.bookingResource.create({ data: { tenantId: tenantB.id, name: 'B table', kind: 'TABLE' } }),
    );
    const seenByA = await withTenantContext(tenantA.id, (tx) =>
      tx.bookingResource.findMany({ where: { name: 'B table' } }),
    );
    expect(seenByA).toHaveLength(0);
    expect(await prisma.bookingResource.count()).toBe(0);
  });

  it('7b. template KB sources are unique per tenant only, invisible across tenants', async () => {
    const templateSource = (tenantId: string) =>
      withTenantContext(tenantId, (tx) =>
        tx.knowledgeSource.create({
          data: {
            tenantId,
            title: 'Dental — Starter knowledge base',
            type: 'FAQ',
            status: 'READY',
            templateKey: 'dental',
            locale: 'hy',
            document: { version: 1, sections: [] },
          },
        }),
      );
    // Same (template_key, locale) in two tenants: the partial unique index is tenant-scoped.
    await templateSource(tenantA.id);
    await templateSource(tenantB.id);
    // …but a second copy within one tenant is rejected.
    await expect(templateSource(tenantA.id)).rejects.toSatisfy((err: unknown) =>
      isUniqueViolationOnModel(err, 'KnowledgeSource'),
    );
    const seenByA = await withTenantContext(tenantA.id, (tx) =>
      tx.knowledgeSource.findMany({ where: { templateKey: 'dental' }, select: { tenantId: true } }),
    );
    expect(seenByA).toEqual([{ tenantId: tenantA.id }]);
    expect(await prisma.knowledgeSource.count()).toBe(0);
  });

  it('8. waitlist_entries has ENABLE + FORCE row-level security and isolates tenants', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'waitlist_entries'`;
    expect(flags).toEqual({ rls: true, force: true });

    const contactB = tenantB.contactIds[0] ?? '';
    const entry = await withTenantContext(tenantB.id, (tx) =>
      tx.waitlistEntry.create({
        data: {
          tenantId: tenantB.id,
          contactId: contactB,
          serviceId: tenantB.serviceIds[0] ?? null,
          preferredDate: '2027-01-15',
          preferredTimeNote: 'after 18:00',
        },
      }),
    );

    // Tenant A cannot read, update or delete Tenant B's entry.
    const seenByA = await withTenantContext(tenantA.id, (tx) =>
      tx.waitlistEntry.findMany({ where: { id: entry.id } }),
    );
    expect(seenByA).toHaveLength(0);
    const updatedByA = await withTenantContext(tenantA.id, (tx) =>
      tx.waitlistEntry.updateMany({ where: { id: entry.id }, data: { status: 'CANCELLED' } }),
    );
    expect(updatedByA.count).toBe(0);
    const deletedByA = await withTenantContext(tenantA.id, (tx) =>
      tx.waitlistEntry.deleteMany({ where: { id: entry.id } }),
    );
    expect(deletedByA.count).toBe(0);

    // No tenant context → fails closed.
    expect(await prisma.waitlistEntry.count()).toBe(0);

    // WITH CHECK: Tenant A cannot insert a row for Tenant B.
    const attempt = withTenantContext(tenantA.id, (tx) =>
      tx.waitlistEntry.create({ data: { tenantId: tenantB.id, contactId: contactB } }),
    );
    await expect(attempt).rejects.toThrow(/row-level security/i);

    const stillOpen = await withTenantContext(tenantB.id, (tx) =>
      tx.waitlistEntry.findUniqueOrThrow({ where: { id: entry.id } }),
    );
    expect(stillOpen.status).toBe('OPEN');
  });

  it('9. channel_connections keeps FORCE RLS; resolve_channel_connection_tenant routes webhooks without leaking secrets', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'channel_connections'`;
    expect(flags).toEqual({ rls: true, force: true });

    const accountId = `rls-wa-${randomUUID()}`;
    const conn = await withTenantContext(tenantA.id, (tx) =>
      tx.channelConnection.create({
        data: {
          tenantId: tenantA.id,
          type: 'WHATSAPP',
          status: 'CONNECTED',
          externalAccountId: accountId,
          encryptedCredentials: 'v1:secret-blob',
        },
      }),
    );

    // No tenant context: the table itself stays invisible (fails closed)…
    expect(await prisma.channelConnection.count()).toBe(0);
    // …but the narrow resolver returns exactly ids + status.
    const resolved = await resolveChannelConnectionTenant('WHATSAPP', accountId);
    expect(resolved).toEqual({ tenantId: tenantA.id, connectionId: conn.id, status: 'CONNECTED' });
    const [raw] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM resolve_channel_connection_tenant('WHATSAPP'::"ChannelType", ${accountId})`;
    expect(Object.keys(raw ?? {}).sort()).toEqual(['connection_id', 'status', 'tenant_id']);
    expect(await resolveChannelConnectionTenant('INSTAGRAM', accountId)).toBeNull();
    expect(await resolveChannelConnectionTenant('WHATSAPP', `${accountId}-unknown`)).toBeNull();

    // Tenant B cannot see it, and (type, external_account_id) is globally unique.
    const seenByB = await withTenantContext(tenantB.id, (tx) =>
      tx.channelConnection.findMany({ where: { externalAccountId: accountId } }),
    );
    expect(seenByB).toHaveLength(0);
    const duplicate = withTenantContext(tenantB.id, (tx) =>
      tx.channelConnection.create({
        data: { tenantId: tenantB.id, type: 'WHATSAPP', externalAccountId: accountId },
      }),
    );
    await expect(duplicate).rejects.toMatchObject({ code: 'P2002' });
    // Under RLS Postgres hides the key detail (target = null), so callers must
    // match the violation by model rather than by field.
    const caught = await duplicate.catch((err: unknown) => err);
    expect(isUniqueViolationOnModel(caught, 'ChannelConnection')).toBe(true);
    expect(isUniqueViolationOnModel(caught, 'Message')).toBe(false);
  });

  it('10. subscriptions keeps FORCE RLS; resolve_subscription_tenant_by_paddle routes Paddle webhooks by id only', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'subscriptions'`;
    expect(flags).toEqual({ rls: true, force: true });

    const subId = `sub_rls_${randomUUID()}`;
    const custA = `ctm_rls_a_${randomUUID()}`;
    await withTenantContext(tenantA.id, (tx) =>
      tx.subscription.create({
        data: {
          tenantId: tenantA.id,
          plan: 'BUSINESS_VIP',
          status: 'ACTIVE',
          paddleSubscriptionId: subId,
          paddleCustomerId: custA,
        },
      }),
    );

    // No tenant context: the table itself stays invisible (fails closed)…
    expect(await prisma.subscription.count()).toBe(0);
    // …and tenant B cannot read or overwrite tenant A's row.
    expect(
      await withTenantContext(tenantB.id, (tx) =>
        tx.subscription.findMany({ where: { tenantId: tenantA.id } }),
      ),
    ).toHaveLength(0);
    const hijack = await withTenantContext(tenantB.id, (tx) =>
      tx.subscription.updateMany({
        where: { tenantId: tenantA.id },
        data: { plan: 'STARTER' },
      }),
    );
    expect(hijack.count).toBe(0);
    const forged = withTenantContext(tenantB.id, (tx) =>
      tx.subscription.create({ data: { tenantId: tenantA.id } }),
    );
    await expect(forged).rejects.toThrow();

    // The narrow resolver returns the tenant id only: by subscription id first,
    // by customer id only when it maps to exactly one tenant.
    expect(await resolveSubscriptionTenantByPaddle(subId, null)).toBe(tenantA.id);
    expect(await resolveSubscriptionTenantByPaddle(null, custA)).toBe(tenantA.id);
    expect(await resolveSubscriptionTenantByPaddle(`${subId}-unknown`, null)).toBeNull();
    expect(await resolveSubscriptionTenantByPaddle(null, null)).toBeNull();
    const [raw] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM resolve_subscription_tenant_by_paddle(${subId}::text, NULL::text)`;
    expect(Object.keys(raw ?? {})).toEqual(['tenant_id']);

    // A customer id shared by two tenants is ambiguous → not resolvable by customer id.
    const sharedCustomer = `ctm_rls_shared_${randomUUID()}`;
    for (const tenantId of [tenantA.id, tenantB.id]) {
      await withTenantContext(tenantId, (tx) =>
        tx.subscription.upsert({
          where: { tenantId },
          create: { tenantId, paddleCustomerId: sharedCustomer },
          update: { paddleCustomerId: sharedCustomer },
        }),
      );
    }
    expect(await resolveSubscriptionTenantByPaddle(null, sharedCustomer)).toBeNull();
    expect(await resolveSubscriptionTenantByPaddle(subId, sharedCustomer)).toBe(tenantA.id);

    // EXECUTE is granted to stratosfera_app only (never PUBLIC).
    const [acl] = await prisma.$queryRaw<{ public_exec: boolean; app_exec: boolean }[]>`
      SELECT
        has_function_privilege('public', 'resolve_subscription_tenant_by_paddle(text, text)', 'EXECUTE') AS public_exec,
        has_function_privilege('stratosfera_app', 'resolve_subscription_tenant_by_paddle(text, text)', 'EXECUTE') AS app_exec`;
    expect(acl).toEqual({ public_exec: false, app_exec: true });
  });

  it('11. billing_webhook_events is an append-only global ledger for the app role', async () => {
    const eventId = `evt_rls_${randomUUID()}`;
    await prisma.billingWebhookEvent.create({
      data: { eventId, eventType: 'subscription.updated' },
    });
    await expect(
      prisma.billingWebhookEvent.create({ data: { eventId, eventType: 'subscription.updated' } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.billingWebhookEvent.delete({ where: { eventId } })).rejects.toThrow();
  });

  it('12. weekly_win_emails has FORCE RLS; list_weekly_win_candidates exposes only id + timezone of opted-in tenants', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'weekly_win_emails'`;
    expect(flags).toEqual({ rls: true, force: true });

    await withTenantContext(tenantA.id, (tx) =>
      tx.weeklyWinEmail.create({
        data: { tenantId: tenantA.id, isoWeek: '2026-W51', status: 'SENT' },
      }),
    );
    expect(await prisma.weeklyWinEmail.count()).toBe(0);
    const seenByB = await withTenantContext(tenantB.id, (tx) => tx.weeklyWinEmail.findMany());
    expect(seenByB).toHaveLength(0);
    const forged = withTenantContext(tenantB.id, (tx) =>
      tx.weeklyWinEmail.create({
        data: { tenantId: tenantA.id, isoWeek: '2026-W52', status: 'SENT' },
      }),
    );
    await expect(forged).rejects.toThrow();
    await expect(
      withTenantContext(
        tenantA.id,
        (tx) =>
          tx.$executeRaw`INSERT INTO weekly_win_emails (tenant_id, iso_week, status)
                       VALUES (${tenantA.id}::uuid, '2026-W53', 'BOGUS')`,
      ),
    ).rejects.toThrow();

    const [raw] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM list_weekly_win_candidates() LIMIT 1`;
    expect(Object.keys(raw ?? {}).sort()).toEqual(['tenant_id', 'timezone']);
    const before = (await listWeeklyWinCandidates()).map((c) => c.tenantId);
    expect(before).toEqual(expect.arrayContaining([tenantA.id, tenantB.id]));
    await withTenantContext(tenantB.id, (tx) =>
      tx.tenant.update({ where: { id: tenantB.id }, data: { weeklyWinEnabled: false } }),
    );
    const after = (await listWeeklyWinCandidates()).map((c) => c.tenantId);
    expect(after).toContain(tenantA.id);
    expect(after).not.toContain(tenantB.id);
  });

  it('13. ai_reply_turns has FORCE RLS; list_due_ai_turns exposes only the ids of due, unleased turns', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'ai_reply_turns'`;
    expect(flags).toEqual({ rls: true, force: true });

    const past = new Date(Date.now() - 60_000);
    const contactId = tenantA.contactIds[0];
    if (contactId === undefined) throw new Error('expected a seeded contact');
    const seedConversation = (data: { aiPendingDueAt?: Date; aiLeaseExpiresAt?: Date }) =>
      withTenantContext(tenantA.id, (tx) =>
        tx.conversation.create({
          data: { tenantId: tenantA.id, contactId, aiPendingGeneration: 1001, ...data },
          select: { id: true },
        }),
      );
    const due = await seedConversation({ aiPendingDueAt: past });
    const future = await seedConversation({ aiPendingDueAt: new Date(Date.now() + 60_000) });
    const leased = await seedConversation({
      aiPendingDueAt: past,
      aiLeaseExpiresAt: new Date(Date.now() + 60_000),
    });

    const turn = { conversationId: due.id, generation: 1001, kind: 'reply' };
    await withTenantContext(tenantA.id, (tx) =>
      tx.aiReplyTurn.create({ data: { ...turn, tenantId: tenantA.id } }),
    );
    expect(await prisma.aiReplyTurn.count()).toBe(0);
    const seenByB = await withTenantContext(tenantB.id, (tx) => tx.aiReplyTurn.findMany());
    expect(seenByB).toHaveLength(0);
    await expect(
      withTenantContext(tenantB.id, (tx) =>
        tx.aiReplyTurn.create({ data: { ...turn, generation: 1002, tenantId: tenantA.id } }),
      ),
    ).rejects.toThrow();
    await expect(
      withTenantContext(tenantA.id, (tx) =>
        tx.aiReplyTurn.create({
          data: { ...turn, generation: 1003, tenantId: tenantA.id, status: 'BOGUS' },
        }),
      ),
    ).rejects.toThrow();

    const [raw] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM list_due_ai_turns(1)`;
    expect(Object.keys(raw ?? {}).sort()).toEqual(['conversation_id', 'tenant_id']);
    const listed = await listDueAiTurns(200);
    expect(listed).toContainEqual({ tenantId: tenantA.id, conversationId: due.id });
    const ids = listed.map((d) => d.conversationId);
    expect(ids).not.toContain(future.id);
    expect(ids).not.toContain(leased.id);
    // The SQL floor of the limit is 1, never "unlimited".
    expect(await listDueAiTurns(0)).toHaveLength(1);
  });

  it('14. list_due_calendar_syncs exposes only the ids of due bookings with a connected calendar', async () => {
    const past = new Date(Date.now() - 60_000);
    const soon = new Date(Date.now() + 60_000);
    let hour = 0;
    const seedBooking = async (
      tenant: SeededTenant,
      data: Partial<{
        status: 'CONFIRMED' | 'CANCELLED' | 'NO_SHOW';
        calendarSyncStatus: string;
        calendarSyncDueAt: Date | null;
        ended: boolean;
      }>,
    ): Promise<string> => {
      const { ended = false, ...rest } = data;
      hour += 1;
      const startAt = new Date(Date.now() + (ended ? -48 - hour : 48 + hour) * 3_600_000);
      const contactId = tenant.contactIds[0];
      if (contactId === undefined) throw new Error('expected a seeded contact');
      return withTenantContext(tenant.id, async (tx) => {
        const resource =
          (await tx.bookingResource.findFirst({ select: { id: true } })) ??
          (await tx.bookingResource.create({
            data: { tenantId: tenant.id, name: 'Sync room' },
            select: { id: true },
          }));
        const row = await tx.booking.create({
          data: {
            tenantId: tenant.id,
            contactId,
            resourceId: resource.id,
            status: 'CONFIRMED',
            startAt,
            endAt: new Date(startAt.getTime() + 1_800_000),
            calendarSyncStatus: 'PENDING_SYNC',
            idempotencyKey: `sync-${String(hour)}-${tenant.id}`,
            ...rest,
          },
          select: { id: true },
        });
        return row.id;
      });
    };
    const connect = (tenant: SeededTenant, status: 'CONNECTED' | 'REVOKED') =>
      withTenantContext(tenant.id, (tx) =>
        tx.channelConnection.create({
          data: {
            tenantId: tenant.id,
            type: 'GOOGLE_CALENDAR',
            externalAccountId: tenant.id,
            status,
            encryptedCredentials: 'v1:test',
          },
        }),
      );
    await connect(tenantA, 'CONNECTED');
    await connect(tenantB, 'REVOKED');

    const legacy = await seedBooking(tenantA, { calendarSyncDueAt: null });
    const due = await seedBooking(tenantA, { calendarSyncDueAt: past });
    const cancelled = await seedBooking(tenantA, { calendarSyncDueAt: past, status: 'CANCELLED' });
    const excluded = [
      await seedBooking(tenantA, { calendarSyncDueAt: soon }),
      await seedBooking(tenantA, { calendarSyncDueAt: past, calendarSyncStatus: 'SYNCED' }),
      await seedBooking(tenantA, { calendarSyncDueAt: past, calendarSyncStatus: 'FAILED' }),
      await seedBooking(tenantA, { calendarSyncDueAt: past, status: 'NO_SHOW' }),
      await seedBooking(tenantA, { calendarSyncDueAt: past, ended: true }),
      await seedBooking(tenantB, { calendarSyncDueAt: past }),
    ];

    const [raw] = await prisma.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM list_due_calendar_syncs(1)`;
    expect(Object.keys(raw ?? {}).sort()).toEqual(['booking_id', 'tenant_id']);
    const listed = await listDueCalendarSyncs(200);
    const ids = listed.map((d) => d.bookingId);
    expect(ids).toEqual(expect.arrayContaining([legacy, due, cancelled]));
    // Rows from before the migration (no due date) come first.
    expect(ids.indexOf(legacy)).toBeLessThan(ids.indexOf(due));
    for (const id of excluded) expect(ids).not.toContain(id);
    expect(await listDueCalendarSyncs(0)).toHaveLength(1);

    const [fn] = await prisma.$queryRaw<{ definer: boolean; config: string[]; open: boolean }[]>`
      SELECT p.prosecdef AS definer, p.proconfig AS config,
             EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS open
        FROM pg_proc p WHERE p.proname = 'list_due_calendar_syncs'`;
    expect(fn).toEqual({
      definer: true,
      config: ['search_path=public, pg_temp'],
      open: false,
    });
    // The ids alone give no access: rows stay invisible without the tenant context.
    expect(await prisma.booking.count({ where: { id: { in: ids } } })).toBe(0);
  });

  it('15. booking_reminder_sends has FORCE RLS and one row per reminder; send keys are unique per conversation', async () => {
    const [flags] = await prisma.$queryRaw<{ rls: boolean; force: boolean }[]>`
      SELECT relrowsecurity AS rls, relforcerowsecurity AS force
      FROM pg_class WHERE relname = 'booking_reminder_sends'`;
    expect(flags).toEqual({ rls: true, force: true });

    const startAt = new Date(Date.now() + 500 * 3_600_000);
    const seed = (tenant: SeededTenant) =>
      withTenantContext(tenant.id, async (tx) => {
        const contactId = tenant.contactIds[0];
        if (contactId === undefined) throw new Error('expected a seeded contact');
        const resource = await tx.bookingResource.create({
          data: { tenantId: tenant.id, name: 'Reminder room' },
        });
        const booking = await tx.booking.create({
          data: {
            tenantId: tenant.id,
            contactId,
            resourceId: resource.id,
            status: 'CONFIRMED',
            startAt,
            endAt: new Date(startAt.getTime() + 1_800_000),
            idempotencyKey: `reminder-${tenant.id}`,
          },
        });
        const conversation = await tx.conversation.create({
          data: { tenantId: tenant.id, contactId },
        });
        return { bookingId: booking.id, conversationId: conversation.id };
      });
    const a = await seed(tenantA);
    const b = await seed(tenantB);

    const row = { tenantId: tenantA.id, bookingId: a.bookingId, kind: '24h', startAt };
    const claim = (tenant: SeededTenant, data: typeof row & { status?: string }) =>
      withTenantContext(tenant.id, (tx) => tx.bookingReminderSend.create({ data }));
    await claim(tenantA, row);
    await expect(claim(tenantA, row)).rejects.toMatchObject({ code: 'P2002' });
    await expect(claim(tenantA, { ...row, kind: '1h' })).rejects.toThrow();
    await expect(claim(tenantA, { ...row, kind: '2h', status: 'BOGUS' })).rejects.toThrow();
    // WITH CHECK: B can neither insert a row for A nor hand its own row to A.
    await expect(claim(tenantB, { ...row, kind: '2h' })).rejects.toThrow(/row-level security/);
    await claim(tenantB, { ...row, tenantId: tenantB.id, bookingId: b.bookingId });
    await expect(
      withTenantContext(tenantB.id, (tx) =>
        tx.bookingReminderSend.updateMany({ data: { tenantId: tenantA.id } }),
      ),
    ).rejects.toThrow(/row-level security/);

    const where = { bookingId: a.bookingId };
    expect(await prisma.bookingReminderSend.count()).toBe(0);
    const foreign = await withTenantContext(tenantB.id, async (tx) => [
      await tx.bookingReminderSend.count({ where }),
      (await tx.bookingReminderSend.updateMany({ where, data: { status: 'SENT' } })).count,
      (await tx.bookingReminderSend.deleteMany({ where })).count,
    ]);
    expect(foreign).toEqual([0, 0, 0]);
    // The app role may delete its own claims (a rejected send releases one).
    const own = await withTenantContext(tenantA.id, (tx) =>
      tx.bookingReminderSend.deleteMany({ where }),
    );
    expect(own.count).toBe(1);

    const send = (tenant: SeededTenant, conversationId: string, sendKey: string) =>
      withTenantContext(tenant.id, (tx) =>
        tx.message.create({
          data: { tenantId: tenant.id, conversationId, senderType: 'AGENT', body: 'Hi', sendKey },
        }),
      );
    await send(tenantA, a.conversationId, 'same-key');
    await send(tenantB, b.conversationId, 'same-key');
    await expect(send(tenantA, a.conversationId, 'same-key')).rejects.toMatchObject({
      code: 'P2002',
    });
    await expect(send(tenantA, a.conversationId, 'x'.repeat(129))).rejects.toThrow();
    await expect(send(tenantA, a.conversationId, '')).rejects.toThrow();
  });

  it('6. runInDbContext validates the context id itself (no bypass for direct callers)', async () => {
    const attempt = runInDbContext(prisma, 'app.current_tenant_id', "x' OR '1'='1", (tx) =>
      tx.contact.count(),
    );
    await expect(attempt).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
