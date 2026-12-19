import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  WorkspaceSchema,
  addLocalDays,
  mondayOf,
  toLocalDate,
  weeklyWinWindow,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  type WeeklyWinDeps,
  processWeeklyWinSend,
  processWeeklyWinTick,
} from '../modules/weekly-win/weekly-win-worker';
import { TestFixtures, buildTestApp } from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const TZ = 'Asia/Yerevan';
const mail = new MockEmailProvider();
const app = buildTestApp({ emailProvider: mail });
const fixtures = new TestFixtures();

// Created rows use the DB clock; the worker's "now" sits just after them.
const deps: WeeklyWinDeps = {
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
  logger,
  now: () => new Date(Date.now() + 5_000),
};

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let tenantId: string;
let adminEmail: string;
let isoWeek: string;
let week = 0;

/** A fresh ISO week label per test so ledger rows never collide. */
function nextWeek(): string {
  week += 1;
  return `2030-W${String(week).padStart(2, '0')}`;
}

async function insertBooking(opts: {
  start: Date;
  bookedBy: 'AI' | 'HUMAN';
  contactId?: string;
  status?: 'CONFIRMED' | 'CANCELLED';
}): Promise<string> {
  return withTenantContext(tenantId, async (tx) => {
    const resource = await tx.bookingResource.findFirstOrThrow({ select: { id: true } });
    const contactId =
      opts.contactId ??
      (
        await tx.contact.create({
          data: { tenantId, channelType: 'MANUAL', externalUserId: `t:${randomUUID()}` },
        })
      ).id;
    await tx.$executeRaw`
      INSERT INTO bookings (id, tenant_id, contact_id, resource_id, status, start_at, end_at,
                            booked_by, idempotency_key, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${contactId}::uuid, ${resource.id}::uuid,
              ${opts.status ?? 'CONFIRMED'}::"BookingStatus", ${opts.start},
              ${new Date(opts.start.getTime() + 1_800_000)},
              ${opts.bookedBy}::"BookingActor", ${`raw:${randomUUID()}`}, now())`;
    return contactId;
  });
}

async function ledger(week: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.weeklyWinEmail.findUnique({ where: { tenantId_isoWeek: { tenantId, isoWeek: week } } }),
  );
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'weekly-win');
  tenantId = owner.me.tenant.id;
  await owner.agent.patch('/api/v1/workspace').send({ timezone: TZ }).expect(200);
  adminEmail = (await fixtures.addMemberAndLogin(app, tenantId, 'ADMIN', 'ww-admin')).me.user.email;
  await fixtures.addMemberAndLogin(app, tenantId, 'AGENT', 'ww-agent');

  // X: two AI bookings for the same contact + one for another → 2 distinct customers;
  // a cancelled AI booking and a staff booking never count.
  const today = toLocalDate(new Date(), TZ);
  const nextMonday = addLocalDays(mondayOf(today), 7);
  const nextWeekAt = (offset: number, time: string) =>
    zonedDateTimeToUtc(addLocalDays(nextMonday, offset), time, TZ);
  const repeat = await insertBooking({ start: nextWeekAt(0, '10:00'), bookedBy: 'AI' });
  await insertBooking({ start: nextWeekAt(1, '10:00'), bookedBy: 'AI', contactId: repeat });
  await insertBooking({ start: nextWeekAt(2, '10:00'), bookedBy: 'AI' });
  await insertBooking({ start: nextWeekAt(3, '10:00'), bookedBy: 'AI', status: 'CANCELLED' });
  await insertBooking({ start: nextWeekAt(4, '10:00'), bookedBy: 'HUMAN' });
  // Outside next week: not counted in Y.
  await insertBooking({ start: nextWeekAt(8, '10:00'), bookedBy: 'HUMAN' });
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(() => {
  mail.deliveries.length = 0;
  isoWeek = nextWeek();
});

describe('Weekly Win send', () => {
  it('computes X / Y in the workspace timezone and emails OWNER + ADMIN once each', async () => {
    const outcome = await processWeeklyWinSend({ tenantId, isoWeek, correlationId: 'it-ww' }, deps);
    // Y = 4 non-cancelled bookings starting next week (AI ×3 + staff ×1).
    expect(outcome).toEqual({ status: 'sent', recipients: 2, aiCustomers: 2, upcomingBookings: 4 });
    expect(mail.deliveries.map((d) => d.to).sort()).toEqual([owner.email, adminEmail].sort());
    const keys = mail.deliveries.map((d) => d.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((k) => k?.startsWith(`weekly-win-${tenantId}-${isoWeek}-`) === true)).toBe(
      true,
    );
    // New workspaces default to Armenian → the approved HY copy with X / Y filled in.
    expect(mail.deliveries[0]?.text).toContain(
      'Այս շաբաթ բոտը Ձեզ բերել է 2 հաճախորդ։ Հաջորդ շաբաթ ունեք 4 գրանցում. եթե առաջիկա օրերին տոն է կամ չեք աշխատում, նշեք CLOSED Ձեր օրացույցում',
    );
    expect(await ledger(isoWeek)).toMatchObject({
      status: 'SENT',
      aiCustomers: 2,
      upcomingBookings: 4,
    });
  });

  it('two concurrent sends for the same (tenant, week) deliver exactly one email per manager', async () => {
    const payload = { tenantId, isoWeek, correlationId: 'it-ww-race' };
    const outcomes = await Promise.all([
      processWeeklyWinSend(payload, deps),
      processWeeklyWinSend(payload, deps),
    ]);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['sent', 'skipped']);
    expect(mail.deliveries).toHaveLength(2);
    // A replay after SENT is skipped as well.
    expect(await processWeeklyWinSend(payload, deps)).toEqual({
      status: 'skipped',
      reason: 'already_sent',
    });
    expect(mail.deliveries).toHaveLength(2);
  });

  it('a partial failure releases only the SENDING claim; the retry completes without duplicates', async () => {
    const payload = { tenantId, isoWeek, correlationId: 'it-ww-retry' };
    mail.failNext(1);
    await expect(processWeeklyWinSend(payload, deps)).rejects.toThrow(/Weekly win email failed/);
    expect(await ledger(isoWeek)).toBeNull();
    expect(mail.deliveries).toHaveLength(1);

    expect((await processWeeklyWinSend(payload, deps)).status).toBe('sent');
    // The already-delivered recipient replays via its own idempotency key.
    expect(mail.deliveries.map((d) => d.to).sort()).toEqual([owner.email, adminEmail].sort());
    expect((await ledger(isoWeek))?.status).toBe('SENT');
  });

  it('skips a fresh in-flight SENDING claim and reclaims a stale one', async () => {
    await withTenantContext(tenantId, (tx) =>
      tx.weeklyWinEmail.create({ data: { tenantId, isoWeek, status: 'SENDING' } }),
    );
    const payload = { tenantId, isoWeek, correlationId: 'it-ww-stale' };
    expect(await processWeeklyWinSend(payload, deps)).toEqual({
      status: 'skipped',
      reason: 'in_flight',
    });
    await withTenantContext(tenantId, (tx) =>
      tx.weeklyWinEmail.update({
        where: { tenantId_isoWeek: { tenantId, isoWeek } },
        data: { claimedAt: new Date(Date.now() - 16 * 60_000) },
      }),
    );
    expect((await processWeeklyWinSend(payload, deps)).status).toBe('sent');
    expect(mail.deliveries).toHaveLength(2);
  });

  it('respects the opt-out toggle (managers only)', async () => {
    const agent = await fixtures.addMemberAndLogin(app, tenantId, 'AGENT', 'ww-agent-2');
    await agent.agent.patch('/api/v1/workspace').send({ weeklyWinEnabled: false }).expect(403);
    const res = await owner.agent
      .patch('/api/v1/workspace')
      .send({ weeklyWinEnabled: false })
      .expect(200);
    expect(WorkspaceSchema.parse(res.body).weeklyWinEnabled).toBe(false);
    try {
      const outcome = await processWeeklyWinSend(
        { tenantId, isoWeek, correlationId: 'it-ww-off' },
        deps,
      );
      expect(outcome).toEqual({ status: 'skipped', reason: 'disabled' });
      expect(mail.deliveries).toHaveLength(0);
      expect(await ledger(isoWeek)).toBeNull();
    } finally {
      await owner.agent.patch('/api/v1/workspace').send({ weeklyWinEnabled: true }).expect(200);
    }
  });
});

describe('Weekly Win tick', () => {
  it('enqueues one deterministic send per due workspace, only during local Friday 20:xx', async () => {
    const enqueued: { tenantId: string; isoWeek: string }[] = [];
    const queue = {
      enqueueSend: (p: { tenantId: string; isoWeek: string }) => {
        enqueued.push({ tenantId: p.tenantId, isoWeek: p.isoWeek });
        return Promise.resolve();
      },
    };
    const friday = new Date('2026-12-18T16:00:00Z'); // 20:00 in Yerevan
    const tick = (at: Date) =>
      processWeeklyWinTick(
        {
          queue,
          logger,
          now: () => at,
          listCandidates: () =>
            Promise.resolve([
              { tenantId, timezone: TZ },
              { tenantId: randomUUID(), timezone: 'America/New_York' },
              { tenantId: randomUUID(), timezone: 'Not/AZone' },
            ]),
        },
        'it-tick',
      );
    expect(await tick(friday)).toEqual({ candidates: 3, due: 1 });
    expect(enqueued).toEqual([{ tenantId, isoWeek: weeklyWinWindow(friday, TZ).isoWeek }]);
    enqueued.length = 0;
    expect(await tick(new Date('2026-12-18T17:00:00Z'))).toEqual({ candidates: 3, due: 0 });
    expect(enqueued).toHaveLength(0);
  });

  it('the real candidate list includes this opted-in workspace', async () => {
    const { listWeeklyWinCandidates } = await import('@stratosfera/db');
    const candidates = await listWeeklyWinCandidates();
    expect(candidates).toContainEqual({ tenantId, timezone: TZ });
  });
});
