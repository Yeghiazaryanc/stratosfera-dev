import { randomUUID } from 'node:crypto';
import { isExclusionViolation, withTenantContext } from '@stratosfera/db';
import {
  BookingResourceSchema,
  type BusinessHours,
  ConnectUrlResponseSchema,
  type CalendarEventLite,
  type CalendarSyncJobPayload,
  ErrorResponseSchema,
  SandboxConversationSchema,
  ServiceSchema,
  addLocalDays,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../lib/logger';
import { createAvailabilityService } from '../modules/bookings/availability.service';
import { createBookingToolset } from '../modules/bookings/booking-tools';
import { createBookingService } from '../modules/bookings/booking.service';
import type { CalendarSyncScheduler } from '../modules/bookings/calendar-sync-queue';
import { processCalendarSyncJob } from '../modules/bookings/calendar-sync-worker';
import { createWaitlistService } from '../modules/bookings/waitlist.service';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
import {
  type CalendarEventInput,
  type CalendarProvider,
  CalendarProviderError,
  type ListEventsQuery,
  type OAuthTokens,
  type ProviderCalendar,
} from '../modules/calendar/calendar-provider';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import {
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createRecordingEngagementScheduler,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
} from './helpers/test-app';

const TZ = 'Asia/Yerevan';
const logger = createLogger({ level: 'silent' });
const mail = new MockEmailProvider();
const app = buildTestApp({ emailProvider: mail });
const fixtures = new TestFixtures();
const now = () => new Date();

/** Mock calendar (delegating OAuth) with scripted events and injectable write failures. */
class ScriptedCalendarProvider implements CalendarProvider {
  readonly mode = 'mock' as const;
  private readonly base = new MockCalendarProvider();
  events: CalendarEventLite[] = [];
  failCreateOnCall: number | null = null;
  createCalls = 0;
  created: CalendarEventInput[] = [];
  updated: string[] = [];
  missingEventIds = new Set<string>();
  foundByBookingId = new Map<string, string>();

  buildAuthorizationUrl(state: string): string {
    return this.base.buildAuthorizationUrl(state);
  }

  exchangeCode(): Promise<OAuthTokens> {
    return this.base.exchangeCode();
  }

  refreshAccessToken(): Promise<OAuthTokens> {
    return this.base.refreshAccessToken();
  }

  listCalendars(): Promise<ProviderCalendar[]> {
    return this.base.listCalendars();
  }

  listEvents(_token: string, query: ListEventsQuery): Promise<CalendarEventLite[]> {
    return Promise.resolve(query.calendarId === 'primary' ? [...this.events] : []);
  }

  findEventByBookingId(_t: string, _c: string, bookingId: string): Promise<string | null> {
    return Promise.resolve(this.foundByBookingId.get(bookingId) ?? null);
  }

  createEvent(
    token: string,
    calendarId: string,
    event: CalendarEventInput,
  ): Promise<{ eventId: string }> {
    this.createCalls += 1;
    if (this.failCreateOnCall === this.createCalls) {
      return Promise.reject(new CalendarProviderError('http_error', 'scripted failure'));
    }
    this.created.push(event);
    return this.base.createEvent(token, calendarId, event);
  }

  updateEvent(_t: string, _c: string, eventId: string): Promise<void> {
    if (this.missingEventIds.has(eventId)) {
      return Promise.reject(new CalendarProviderError('not_found', 'gone'));
    }
    this.updated.push(eventId);
    return Promise.resolve();
  }

  deleteEvent(): Promise<void> {
    return Promise.resolve();
  }
}

const calendarProvider = new ScriptedCalendarProvider();
const calendarService = createCalendarConnectionService({
  provider: calendarProvider,
  cipher: TEST_TOKEN_CIPHER,
  logger,
  now,
});
const syncJobs: CalendarSyncJobPayload[] = [];
const calendarSync: CalendarSyncScheduler = {
  enqueue(payload) {
    syncJobs.push(payload);
    return Promise.resolve();
  },
  close: () => Promise.resolve(),
};
const availabilityService = createAvailabilityService({ calendarService, logger, now });
const bookingService = createBookingService({
  calendarService,
  calendarProvider,
  reminders: createRecordingReminderScheduler(),
  calendarSync,
  engagement: createRecordingEngagementScheduler(),
  outboundWebhooks: createRecordingWebhookScheduler(),
  logger,
  now,
});
const waitlistService = createWaitlistService({
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
  logger,
});

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
interface Conv {
  id: string;
  contactId: string;
}

const OPEN: BusinessHours['mon'] = { enabled: true, open: '09:00', close: '18:00' };
const ALL_WEEK: BusinessHours = {
  mon: OPEN,
  tue: OPEN,
  wed: OPEN,
  thu: OPEN,
  fri: OPEN,
  sat: OPEN,
  sun: OPEN,
};
const DATE = addLocalDays(toLocalDate(new Date(), TZ), 3);
const at = (time: string, date = DATE) => zonedDateTimeToUtc(date, time, TZ);

async function createResource(owner: Owner, body: Record<string, unknown>) {
  const res = await owner.agent.post('/api/v1/booking-resources').send(body).expect(201);
  return BookingResourceSchema.parse(res.body);
}

async function createService(owner: Owner, body: Record<string, unknown>) {
  const res = await owner.agent
    .post('/api/v1/services')
    .send({ priceMinor: 10_000, currency: 'AMD', ...body })
    .expect(201);
  return ServiceSchema.parse(res.body);
}

async function sandboxConversation(owner: Owner): Promise<Conv> {
  const res = await owner.agent.post('/api/v1/sandbox/conversations').expect(201);
  const conv = SandboxConversationSchema.parse(res.body);
  const row = await withTenantContext(owner.me.tenant.id, (tx) =>
    tx.conversation.findUniqueOrThrow({ where: { id: conv.id }, select: { contactId: true } }),
  );
  return { id: conv.id, contactId: row.contactId };
}

async function contactOf(tenantId: string): Promise<string> {
  return withTenantContext(tenantId, async (tx) => {
    const c = await tx.contact.create({
      data: { tenantId, channelType: 'MANUAL', externalUserId: `t:${randomUUID()}` },
    });
    return c.id;
  });
}

/** Raw INSERT as `stratosfera_app` (bypasses the service and its locks). */
function rawInsert(
  tenantId: string,
  contactId: string,
  resourceId: string,
  start: Date,
  end: Date,
  quantity = 1,
  usesUnitCapacity = false,
) {
  return withTenantContext(
    tenantId,
    (tx) =>
      tx.$executeRaw`
      INSERT INTO bookings (id, tenant_id, contact_id, resource_id, status, start_at, end_at,
                            quantity, uses_unit_capacity, idempotency_key, updated_at)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${contactId}::uuid, ${resourceId}::uuid,
              'CONFIRMED'::"BookingStatus", ${start}, ${end}, ${quantity}, ${usesUnitCapacity},
              ${`raw:${randomUUID()}`}, now())`,
  );
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.message} ${JSON.stringify(err)}` : String(err);
}

let owner: Owner;
let tenantId: string;

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'units-combo');
  tenantId = owner.me.tenant.id;
  await owner.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('DB guards: GiST for single-unit, peak-sum trigger for multi-unit', () => {
  it('still rejects overlapping CONFIRMED rows on a single-unit resource', async () => {
    const r = await createResource(owner, { name: 'Solo chair', kind: 'SPECIALIST' });
    const contact = await contactOf(tenantId);
    await rawInsert(tenantId, contact, r.id, at('10:00'), at('11:00'));
    const err = await rawInsert(tenantId, contact, r.id, at('10:30'), at('11:30')).catch(
      (e: unknown) => e,
    );
    expect(isExclusionViolation(err, 'bookings_no_overlap_confirmed')).toBe(true);
  });

  it('rejects quantity > unit_capacity even on a single-unit resource (raw SQL)', async () => {
    const r = await createResource(owner, { name: 'Solo bed', kind: 'ROOM' });
    const contact = await contactOf(tenantId);
    const err = await rawInsert(tenantId, contact, r.id, at('12:00'), at('13:00'), 2).catch(
      (e: unknown) => e,
    );
    expect(errorText(err)).toContain('bookings_unit_capacity');
    expect(isExclusionViolation(err, 'bookings_unit_capacity')).toBe(true);
  });

  it('cannot spoof uses_unit_capacity on a single-unit resource', async () => {
    const r = await createResource(owner, { name: 'Spoof chair', kind: 'SPECIALIST' });
    const contact = await contactOf(tenantId);
    await rawInsert(tenantId, contact, r.id, at('10:00'), at('11:00'), 1, true);
    const err = await rawInsert(tenantId, contact, r.id, at('10:00'), at('11:00'), 1, true).catch(
      (e: unknown) => e,
    );
    expect(isExclusionViolation(err, 'bookings_no_overlap_confirmed')).toBe(true);
    const flags = await withTenantContext(tenantId, (tx) =>
      tx.booking.findMany({ where: { resourceId: r.id }, select: { usesUnitCapacity: true } }),
    );
    expect(flags.every((f) => !f.usesUnitCapacity)).toBe(true);
  });

  it('allows overlaps up to the peak and rejects capacity + 1 (staggered sums)', async () => {
    const r = await createResource(owner, { name: 'Beds', kind: 'ROOM', unitCapacity: 3 });
    const contact = await contactOf(tenantId);
    await rawInsert(tenantId, contact, r.id, at('10:00'), at('11:00'), 2);
    await rawInsert(tenantId, contact, r.id, at('11:00'), at('12:00'), 2);
    // Peak over [10:30, 11:30) is 2 (back-to-back rows never add up) → 1 more fits.
    await rawInsert(tenantId, contact, r.id, at('10:30'), at('11:30'), 1);
    const err = await rawInsert(tenantId, contact, r.id, at('10:45'), at('11:15'), 1).catch(
      (e: unknown) => e,
    );
    expect(isExclusionViolation(err, 'bookings_unit_capacity')).toBe(true);
  });

  it('serializes concurrent raw inserts: exactly unit_capacity succeed', async () => {
    const r = await createResource(owner, { name: 'Courts', kind: 'COURT', unitCapacity: 3 });
    const contact = await contactOf(tenantId);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => rawInsert(tenantId, contact, r.id, at('14:00'), at('15:00'))),
    );
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(3);
  });

  it('serializes concurrent service bookings with quantity', async () => {
    const r = await createResource(owner, { name: 'Kayaks', kind: 'COURT', unitCapacity: 5 });
    const svc = await createService(owner, { name: 'Kayak tour', durationMinutes: 60 });
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, (_, i) =>
        bookingService.create(
          tenantId,
          {
            serviceId: svc.id,
            resourceId: r.id,
            startAt: at('09:00'),
            quantity: 2,
            customerName: `Guest ${String(i)}`,
            idempotencyKey: `kayak-${randomUUID()}`,
          },
          { kind: 'HUMAN', userId: owner.me.user.id },
          'corr-kayak',
        ),
      ),
    );
    const ok = results.filter((x) => x.status === 'fulfilled');
    expect(ok).toHaveLength(2); // 2 × 2 = 4 ≤ 5 < 6
    for (const failed of results.filter((x) => x.status === 'rejected')) {
      expect(failed.reason).toMatchObject({ code: 'SLOT_UNAVAILABLE' });
    }
  });

  it('rejects a capacity downgrade below the booked peak and syncs the flag on a valid one', async () => {
    const r = await createResource(owner, { name: 'Suites x2', kind: 'ROOM', unitCapacity: 2 });
    const contact = await contactOf(tenantId);
    await rawInsert(tenantId, contact, r.id, at('10:00'), at('11:00'));
    await rawInsert(tenantId, contact, r.id, at('10:30'), at('11:30'));
    const res = await owner.agent
      .patch(`/api/v1/booking-resources/${r.id}`)
      .send({ unitCapacity: 1 })
      .expect(400);
    expect(ErrorResponseSchema.parse(res.body).error.fieldErrors?.unitCapacity).toBeDefined();

    const r2 = await createResource(owner, { name: 'Suites x3', kind: 'ROOM', unitCapacity: 3 });
    await rawInsert(tenantId, contact, r2.id, at('10:00'), at('11:00'));
    await owner.agent
      .patch(`/api/v1/booking-resources/${r2.id}`)
      .send({ unitCapacity: 1 })
      .expect(200);
    const row = await withTenantContext(tenantId, (tx) =>
      tx.booking.findFirstOrThrow({
        where: { resourceId: r2.id },
        select: { usesUnitCapacity: true },
      }),
    );
    expect(row.usesUnitCapacity).toBe(false);
  });

  it('never lets another tenant change a resource or see its bookings', async () => {
    const other = await fixtures.registerOwner(app, 'units-other');
    const r = await createResource(owner, { name: 'Private beds', kind: 'ROOM', unitCapacity: 2 });
    const updated = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.bookingResource.updateMany({ where: { id: r.id }, data: { unitCapacity: 1 } }),
    );
    expect(updated.count).toBe(0);
    const seen = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.booking.count({ where: { resourceId: r.id } }),
    );
    expect(seen).toBe(0);
  });
});

describe('category eligibility (service flow)', () => {
  it('never overflows a full categorized resource onto an untagged one', async () => {
    const tenant = await fixtures.registerOwner(app, 'units-suite');
    const tid = tenant.me.tenant.id;
    await tenant.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
    const suite = await createResource(tenant, {
      name: 'Suite',
      kind: 'SPECIALIST',
      category: 'Suite',
    });
    const svc = await createService(tenant, {
      name: 'Suite hour',
      durationMinutes: 60,
      category: 'suite',
    });
    const actor = { kind: 'HUMAN' as const, userId: tenant.me.user.id };
    const first = await bookingService.create(
      tid,
      {
        serviceId: svc.id,
        startAt: at('10:00'),
        customerName: 'A',
        idempotencyKey: `s-${randomUUID()}`,
      },
      actor,
      'corr-suite',
    );
    expect(first.booking.resourceId).toBe(suite.id);
    // The auto-created untagged "Default" resource is free, but must not be used.
    await expect(
      bookingService.create(
        tid,
        {
          serviceId: svc.id,
          startAt: at('10:00'),
          customerName: 'B',
          idempotencyKey: `s-${randomUUID()}`,
        },
        actor,
        'corr-suite',
      ),
    ).rejects.toMatchObject({ code: 'SLOT_UNAVAILABLE' });
  });
});

describe('not-yet-priced (UNSET) services in AI tools', () => {
  let owner: Owner;
  let tid: string;
  let priced: string;
  let unset: string;
  let free: string;
  let conv: Conv;

  function tools(messageId = randomUUID()) {
    return createBookingToolset({
      tenantId: tid,
      timezone: TZ,
      conversationId: conv.id,
      messageId,
      contactId: conv.contactId,
      correlationId: 'corr-price-status',
      bookingService,
      availabilityService,
      waitlistService,
    });
  }

  beforeAll(async () => {
    owner = await fixtures.registerOwner(app, 'price-status');
    tid = owner.me.tenant.id;
    await owner.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
    priced = (await createService(owner, { name: 'Cut', durationMinutes: 30 })).id;
    const unsetSvc = await createService(owner, {
      name: 'Coloring',
      durationMinutes: 30,
      priceMinor: 0,
      priceStatus: 'UNSET',
    });
    expect(unsetSvc.priceStatus).toBe('UNSET');
    unset = unsetSvc.id;
    free = (
      await createService(owner, {
        name: 'Consultation',
        durationMinutes: 30,
        priceMinor: 0,
        priceStatus: 'FREE',
      })
    ).id;
    conv = await sandboxConversation(owner);
  });

  const ComboCheck = z.object({
    ok: z.literal(true),
    data: z.object({
      suggestedCombos: z.array(
        z.object({
          hasUnsetPrice: z.boolean(),
          totalPriceMinor: z.number().nullable().optional(),
          legs: z.array(z.object({ priceStatus: z.string() })),
        }),
      ),
    }),
  });

  it('a combo with an UNSET leg has no total (never a partial / zero sum)', async () => {
    const res = ComboCheck.parse(
      await tools().execute('check_combo_availability', {
        serviceIds: [priced, unset],
        date: DATE,
        preferredTime: '10:00',
      }),
    );
    expect(res.data.suggestedCombos.length).toBeGreaterThan(0);
    for (const combo of res.data.suggestedCombos) {
      expect(combo.hasUnsetPrice).toBe(true);
      expect(combo.totalPriceMinor).toBeNull();
      expect(combo.legs.map((l) => l.priceStatus)).toEqual(['SET', 'UNSET']);
    }
  });

  it('a FREE leg contributes 0 to an otherwise fully priced total', async () => {
    const res = ComboCheck.parse(
      await tools().execute('check_combo_availability', {
        serviceIds: [priced, free],
        date: DATE,
        preferredTime: '12:00',
      }),
    );
    for (const combo of res.data.suggestedCombos) {
      expect(combo.hasUnsetPrice).toBe(false);
      expect(combo.totalPriceMinor).toBe(10_000);
    }
  });

  it('book_combo_appointment returns totalValueMinor null + hasUnsetPrice', async () => {
    const res = z
      .object({
        ok: z.literal(true),
        data: z.object({ totalValueMinor: z.number().nullable(), hasUnsetPrice: z.boolean() }),
      })
      .parse(
        await tools().execute('book_combo_appointment', {
          serviceIds: [priced, unset],
          date: DATE,
          time: '14:00',
          customerName: 'Mane',
        }),
      );
    expect(res.data).toEqual({ totalValueMinor: null, hasUnsetPrice: true });
  });

  it('book_appointment exposes priceStatus and never quotes an UNSET value', async () => {
    const res = z
      .object({
        ok: z.literal(true),
        data: z.object({ priceStatus: z.string(), estimatedValueMinor: z.number().nullable() }),
      })
      .parse(
        await tools().execute('book_appointment', {
          serviceId: unset,
          date: DATE,
          time: '16:00',
          customerName: 'Mane',
        }),
      );
    expect(res.data).toEqual({ priceStatus: 'UNSET', estimatedValueMinor: null });
  });
});

describe('sequential combo booking', () => {
  let salon: Owner;
  let tid: string;
  let ani: string;
  let nare: string;
  let haircut: string;
  let manicure: string;
  let conv: Conv;

  const Combo = z.object({
    ok: z.literal(true),
    data: z.object({
      status: z.literal('combo_booked'),
      comboGroupId: z.uuid(),
      legs: z.array(
        z.object({ bookingId: z.uuid(), localTime: z.string(), localEndTime: z.string() }),
      ),
    }),
  });

  function tools(c: Conv, messageId = randomUUID()) {
    return createBookingToolset({
      tenantId: tid,
      timezone: TZ,
      conversationId: c.id,
      messageId,
      contactId: c.contactId,
      correlationId: 'corr-combo',
      bookingService,
      availabilityService,
      waitlistService,
    });
  }

  const legsOf = (groupId: string) =>
    withTenantContext(tid, (tx) =>
      tx.booking.findMany({
        where: { comboGroupId: groupId },
        orderBy: { comboPosition: 'asc' },
      }),
    );

  beforeAll(async () => {
    salon = await fixtures.registerOwner(app, 'combo-salon');
    tid = salon.me.tenant.id;
    await salon.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
    ani = (await createResource(salon, { name: 'Ani', category: 'Hair' })).id;
    nare = (await createResource(salon, { name: 'Nare', category: 'Nails' })).id;
    haircut = (
      await createService(salon, { name: 'Haircut', durationMinutes: 60, category: 'Hair' })
    ).id;
    manicure = (
      await createService(salon, { name: 'Manicure', durationMinutes: 30, category: 'Nails' })
    ).id;
    conv = await sandboxConversation(salon);
  });

  it('offers at most 2 combos with zero-gap legs on the right specialists', async () => {
    const res = await tools(conv).execute('check_combo_availability', {
      serviceIds: [haircut, manicure],
      date: DATE,
      preferredTime: '10:00',
    });
    const data = z
      .object({
        ok: z.literal(true),
        data: z.object({
          suggestedCombos: z.array(
            z.object({
              localStartTime: z.string(),
              legs: z.array(
                z.object({
                  localTime: z.string(),
                  localEndTime: z.string(),
                  resource: z.object({ id: z.string() }),
                }),
              ),
            }),
          ),
        }),
      })
      .parse(res).data;
    expect(data.suggestedCombos.length).toBeLessThanOrEqual(2);
    const first = data.suggestedCombos.find((c) => c.localStartTime === '10:00');
    expect(first?.legs.map((l) => [l.localTime, l.localEndTime, l.resource.id])).toEqual([
      ['10:00', '11:00', ani],
      ['11:00', '11:30', nare],
    ]);
  });

  it('caps suggested + next-day fallback combos at 2 in total', async () => {
    const res = await tools(conv).execute('check_combo_availability', {
      serviceIds: [haircut, manicure],
      date: addLocalDays(DATE, 1),
      afterTime: '17:45', // no 90-minute chain fits before the 18:00 close
    });
    const data = z
      .object({
        ok: z.literal(true),
        data: z.object({
          suggestedCombos: z.array(z.unknown()),
          nextAvailableCombos: z.array(z.object({ localDate: z.string() })),
        }),
      })
      .parse(res).data;
    expect(data.suggestedCombos).toHaveLength(0);
    expect(data.nextAvailableCombos.length).toBeGreaterThan(0);
    expect(data.suggestedCombos.length + data.nextAvailableCombos.length).toBeLessThanOrEqual(2);
    expect(data.nextAvailableCombos.every((c) => c.localDate > addLocalDays(DATE, 1))).toBe(true);
  });

  it('books all legs atomically and is idempotent on retry', async () => {
    const messageId = randomUUID();
    const args = {
      serviceIds: [haircut, manicure],
      date: DATE,
      time: '10:00',
      customerName: 'Lilit',
    };
    const first = Combo.parse(await tools(conv, messageId).execute('book_combo_appointment', args));
    expect(first.data.legs.map((l) => [l.localTime, l.localEndTime])).toEqual([
      ['10:00', '11:00'],
      ['11:00', '11:30'],
    ]);
    const retry = Combo.parse(await tools(conv, messageId).execute('book_combo_appointment', args));
    expect(retry.data.comboGroupId).toBe(first.data.comboGroupId);
    expect(await legsOf(first.data.comboGroupId)).toHaveLength(2);
  });

  it('rolls back every leg when leg 2 collides', async () => {
    const staff = { kind: 'HUMAN' as const, userId: salon.me.user.id };
    await bookingService.create(
      tid,
      {
        serviceId: manicure,
        resourceId: nare,
        startAt: at('14:00'),
        customerName: 'Walk-in',
        idempotencyKey: `w-${randomUUID()}`,
      },
      staff,
      'corr-combo',
    );
    const other = await sandboxConversation(salon);
    const before = await withTenantContext(tid, (tx) => tx.booking.count());
    const res = await tools(other).execute('book_combo_appointment', {
      serviceIds: [haircut, manicure],
      date: DATE,
      time: '13:00',
      customerName: 'Rita',
    });
    expect(res).toMatchObject({ ok: false, code: 'SLOT_UNAVAILABLE' });
    expect(await withTenantContext(tid, (tx) => tx.booking.count())).toBe(before);
  });

  it('friend combo keeps the requester contact and skips the duplicate guard', async () => {
    const friendConv = await sandboxConversation(salon);
    await withTenantContext(tid, (tx) =>
      tx.contact.update({ where: { id: friendConv.contactId }, data: { displayName: 'Mariam' } }),
    );
    const own = Combo.parse(
      await tools(friendConv).execute('book_combo_appointment', {
        serviceIds: [haircut, manicure],
        date: addLocalDays(DATE, 2),
        time: '10:00',
        customerName: 'Mariam',
      }),
    );
    expect(own.data.legs).toHaveLength(2);
    // Same time, for a friend, on free specialists of the same categories → allowed.
    await createResource(salon, { name: 'Gohar', category: 'Hair' });
    await createResource(salon, { name: 'Sona', category: 'Nails' });
    const forFriend = Combo.parse(
      await tools(friendConv).execute('book_combo_appointment', {
        serviceIds: [haircut, manicure],
        date: addLocalDays(DATE, 2),
        time: '10:00',
        customerName: 'Mariam',
        forSomeoneElse: true,
        attendeeName: 'Anahit',
      }),
    );
    const legs = await legsOf(forFriend.data.comboGroupId);
    expect(legs.every((l) => l.contactId === friendConv.contactId)).toBe(true);
    expect(legs[0]?.notes ?? '').toContain('Anahit');
    const contact = await withTenantContext(tid, (tx) =>
      tx.contact.findUniqueOrThrow({ where: { id: friendConv.contactId } }),
    );
    expect(contact.displayName).toBe('Mariam');
  });

  it('AI cancel of one leg cancels the combo; AI reschedule is refused', async () => {
    const c = await sandboxConversation(salon);
    const booked = Combo.parse(
      await tools(c).execute('book_combo_appointment', {
        serviceIds: [haircut, manicure],
        date: addLocalDays(DATE, 4),
        time: '15:00',
        customerName: 'Gayane',
      }),
    );
    const legId = booked.data.legs[1]?.bookingId ?? '';
    const moved = await tools(c).execute('reschedule_appointment', {
      bookingId: legId,
      newDate: addLocalDays(DATE, 4),
      newTime: '16:00',
    });
    expect(moved).toMatchObject({ ok: false, code: 'COMBO_RESCHEDULE_UNSUPPORTED' });
    const cancelled = await tools(c).execute('cancel_appointment', { bookingId: legId });
    expect(cancelled).toMatchObject({ ok: true, data: { comboCancelled: true } });
    const legs = await legsOf(booked.data.comboGroupId);
    expect(legs.map((l) => l.status)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  it('rejects combos in MULTI_DAY mode', async () => {
    const hotel = await fixtures.registerOwner(app, 'combo-hotel');
    await hotel.agent.patch('/api/v1/ai-config').send({ bookingMode: 'MULTI_DAY' }).expect(200);
    const a = await createService(hotel, { name: 'Night', durationMinutes: 60 });
    const b = await createService(hotel, { name: 'Spa', durationMinutes: 60 });
    const hotelConv = await sandboxConversation(hotel);
    const res = await createBookingToolset({
      tenantId: hotel.me.tenant.id,
      timezone: TZ,
      conversationId: hotelConv.id,
      messageId: randomUUID(),
      contactId: hotelConv.contactId,
      correlationId: 'corr-hotel',
      bookingService,
      availabilityService,
      waitlistService,
    }).execute('check_combo_availability', { serviceIds: [a.id, b.id], date: DATE });
    expect(res).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
  });
});

describe('Google Calendar: category blocks, closures, partial sync failure + retry', () => {
  let spa: Owner;
  let tid: string;
  let massage: string;
  let manicure: string;
  let conv: Conv;

  beforeAll(async () => {
    spa = await fixtures.registerOwner(app, 'gcal-spa');
    tid = spa.me.tenant.id;
    await spa.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
    await createResource(spa, { name: 'Anna', category: 'Massage' });
    await createResource(spa, { name: 'Bella', category: 'Massage' });
    await createResource(spa, { name: 'Nail desk', category: 'Nails' });
    massage = (
      await createService(spa, { name: 'Massage', durationMinutes: 60, category: 'Massage' })
    ).id;
    manicure = (
      await createService(spa, { name: 'Manicure', durationMinutes: 30, category: 'Nails' })
    ).id;
    // Real OAuth round-trip through the mock provider (tokens encrypted at rest).
    const { url } = ConnectUrlResponseSchema.parse(
      (await spa.agent.post('/api/v1/integrations/google/connect-url').expect(200)).body,
    );
    const callback = await spa.agent.get(url);
    expect(callback.headers.location).toBe('http://localhost:3000/bookings?calendar=connected');
    conv = await sandboxConversation(spa);
  });

  const ev = (summary: string, start: Date, end: Date, extra: Partial<CalendarEventLite> = {}) => ({
    id: randomUUID(),
    status: 'confirmed' as const,
    transparent: false,
    summary,
    start: { dateTime: start.toISOString() },
    end: { dateTime: end.toISOString() },
    privateProps: {},
    ...extra,
  });

  it('a [Category] event consumes one unit of the category pool', async () => {
    calendarProvider.events = [
      ev('[Massage] Client One', at('10:00'), at('11:00')),
      ev('[Massage] Client Two', at('10:00'), at('11:00')),
      ev('[massage] Client Three', at('12:00'), at('13:00')),
    ];
    const res = await availabilityService.getAvailability(
      tid,
      { serviceId: massage, date: DATE },
      'c',
    );
    if (res.mode === 'MULTI_DAY') throw new Error('unexpected mode');
    const starts = res.slots.map((s) => s.startAt);
    expect(starts).not.toContain(at('10:00').toISOString()); // both massage units taken
    const noon = res.slots.find((s) => s.startAt === at('12:00').toISOString());
    expect(noon?.resourceIds).toHaveLength(2); // one floating unit taken, pool still has 1
  });

  it('a CLOSED all-day event (even marked Free) closes the day', async () => {
    const day = addLocalDays(DATE, 1);
    calendarProvider.events = [
      ev('CLOSED', at('00:00', day), at('00:00', addLocalDays(day, 1)), {
        transparent: true,
        start: { date: day },
        end: { date: addLocalDays(day, 1) },
      }),
    ];
    const res = await availabilityService.getAvailability(
      tid,
      { serviceId: massage, date: day },
      'c',
    );
    expect(res).toMatchObject({ closed: true, closedReason: 'CALENDAR_CLOSURE' });
  });

  it('keeps leg 1 SYNCED and leg 2 PENDING_SYNC when the 2nd Google write fails, then retries', async () => {
    calendarProvider.events = [];
    calendarProvider.createCalls = 0;
    calendarProvider.failCreateOnCall = 2;
    calendarProvider.created = [];
    syncJobs.length = 0;
    const res = await createBookingToolset({
      tenantId: tid,
      timezone: TZ,
      conversationId: conv.id,
      messageId: randomUUID(),
      contactId: conv.contactId,
      correlationId: 'corr-sync',
      bookingService,
      availabilityService,
      waitlistService,
    }).execute('book_combo_appointment', {
      serviceIds: [massage, manicure],
      date: addLocalDays(DATE, 5),
      time: '10:00',
      customerName: 'Sync Test',
    });
    const groupId = z
      .object({ ok: z.literal(true), data: z.object({ comboGroupId: z.uuid() }) })
      .parse(res).data.comboGroupId;
    const legs = await withTenantContext(tid, (tx) =>
      tx.booking.findMany({ where: { comboGroupId: groupId }, orderBy: { comboPosition: 'asc' } }),
    );
    expect(legs.map((l) => l.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    expect(legs.map((l) => l.calendarSyncStatus)).toEqual(['SYNCED', 'PENDING_SYNC']);
    // App-created event: category prefix + private ids.
    expect(calendarProvider.created[0]?.summary.startsWith('[Massage] ')).toBe(true);
    expect(calendarProvider.created[0]?.privateProps.stratosferaBookingId).toBe(legs[0]?.id);
    const leg2 = legs[1];
    if (leg2 === undefined) throw new Error('missing leg 2');
    expect(syncJobs.map((j) => j.bookingId)).toEqual([leg2.id]);

    // An earlier insert actually landed (lost response): recovered by private property.
    calendarProvider.failCreateOnCall = null;
    calendarProvider.foundByBookingId.set(leg2.id, 'evt-recovered');
    const outcome = await processCalendarSyncJob(
      { tenantId: tid, bookingId: leg2.id, correlationId: 'corr-sync' },
      { calendarService, calendarProvider, logger, now },
    );
    expect(outcome).toEqual({ status: 'synced', eventId: 'evt-recovered', via: 'recovered' });
    const synced = await withTenantContext(tid, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id: leg2.id } }),
    );
    expect(synced.calendarSyncStatus).toBe('SYNCED');
    expect(synced.externalCalendarEventId).toBe('evt-recovered');

    // Known event id that vanished (404/410) → falls back to create.
    await withTenantContext(tid, (tx) =>
      tx.booking.update({ where: { id: leg2.id }, data: { calendarSyncStatus: 'PENDING_SYNC' } }),
    );
    calendarProvider.missingEventIds.add('evt-recovered');
    calendarProvider.foundByBookingId.delete(leg2.id);
    const recreated = await processCalendarSyncJob(
      { tenantId: tid, bookingId: leg2.id, correlationId: 'corr-sync' },
      { calendarService, calendarProvider, logger, now },
    );
    expect(recreated).toMatchObject({ status: 'synced', via: 'created' });

    // Existing event id → patched in place, no new event.
    await withTenantContext(tid, (tx) =>
      tx.booking.update({ where: { id: leg2.id }, data: { calendarSyncStatus: 'PENDING_SYNC' } }),
    );
    const createsBefore = calendarProvider.createCalls;
    const patched = await processCalendarSyncJob(
      { tenantId: tid, bookingId: leg2.id, correlationId: 'corr-sync' },
      { calendarService, calendarProvider, logger, now },
    );
    expect(patched).toMatchObject({ status: 'synced', via: 'updated' });
    expect(calendarProvider.createCalls).toBe(createsBefore);
  });

  it('own app events never count twice against Postgres', async () => {
    const c = await sandboxConversation(spa);
    const booked = z.object({ ok: z.literal(true), data: z.object({ bookingId: z.uuid() }) }).parse(
      await createBookingToolset({
        tenantId: tid,
        timezone: TZ,
        conversationId: c.id,
        messageId: randomUUID(),
        contactId: c.contactId,
        correlationId: 'corr-own',
        bookingService,
        availabilityService,
        waitlistService,
      }).execute('book_appointment', {
        serviceId: massage,
        date: addLocalDays(DATE, 6),
        time: '10:00',
        customerName: 'Own',
      }),
    );
    // The synced event shows up in Google with our private id (title edited by the owner).
    calendarProvider.events = [
      ev(
        'Renamed by owner',
        at('10:00', addLocalDays(DATE, 6)),
        at('11:00', addLocalDays(DATE, 6)),
        {
          privateProps: { stratosferaBookingId: booked.data.bookingId },
        },
      ),
    ];
    const res = await availabilityService.getAvailability(
      tid,
      { serviceId: massage, date: addLocalDays(DATE, 6) },
      'c',
    );
    if (res.mode === 'MULTI_DAY') throw new Error('unexpected mode');
    const ten = res.slots.find(
      (s) => s.startAt === at('10:00', addLocalDays(DATE, 6)).toISOString(),
    );
    expect(ten?.resourceIds).toHaveLength(1); // only the DB booking counts, not the event too
  });
});
