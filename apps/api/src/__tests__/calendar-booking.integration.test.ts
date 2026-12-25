import { withTenantContext } from '@stratosfera/db';
import {
  AvailabilityResponseSchema,
  BookingPageSchema,
  BookingResourceListSchema,
  BookingResourceSchema,
  BookingSchema,
  type BusinessHours,
  ConnectUrlResponseSchema,
  DashboardSummaryResponseSchema,
  ErrorResponseSchema,
  GoogleCalendarStatusSchema,
  SandboxConversationSchema,
  SendSandboxMessageResponseSchema,
  ServiceSchema,
  addLocalDays,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../lib/logger';
import type { TokenCipher } from '../lib/token-crypto';
import { closeRedis, createRedisClient } from '../lib/redis';
import {
  createLoggingReminderDispatcher,
  processReminderJob,
} from '../modules/bookings/reminder-worker';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
import { CalendarProviderError } from '../modules/calendar/calendar-provider';
import { OAUTH_BROWSER_COOKIE } from '../modules/calendar/calendar.routes';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { createRedisOAuthStateStore, oauthStateRedisKey } from '../modules/calendar/oauth-state';
import {
  AUTH_COOKIE,
  TEST_PASSWORD,
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createRecordingReminderScheduler,
  getSetCookie,
  getSetCookieHeader,
} from './helpers/test-app';

const TZ = 'Asia/Yerevan';
const REDIS_URL = z.string().parse(process.env.REDIS_URL);
const logger = createLogger({ level: 'silent' });
const redis = createRedisClient(REDIS_URL, logger);
const reminders = createRecordingReminderScheduler();
const app = buildTestApp({
  oauthStateStore: createRedisOAuthStateStore(redis),
  reminderScheduler: reminders,
});
const fixtures = new TestFixtures();

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Agent = Owner['agent'];

const OPEN: BusinessHours['mon'] = { enabled: true, open: '09:00', close: '18:00' };
// Open every day so dates relative to "today" are always bookable.
const ALL_WEEK: BusinessHours = {
  mon: OPEN,
  tue: OPEN,
  wed: OPEN,
  thu: OPEN,
  fri: OPEN,
  sat: OPEN,
  sun: OPEN,
};

const today = toLocalDate(new Date(), TZ);
const day = (n: number) => addLocalDays(today, n);
const at = (date: string, time: string) => zonedDateTimeToUtc(date, time, TZ).toISOString();

async function createService(
  agent: Agent,
  name: string,
  durationMinutes: number,
  priceMinor: number,
) {
  const res = await agent
    .post('/api/v1/services')
    .send({ name, durationMinutes, priceMinor, currency: 'AMD' })
    .expect(201);
  return ServiceSchema.parse(res.body);
}

async function createResource(
  agent: Agent,
  body: { name: string; kind: string; capacity?: number; googleCalendarId?: string },
) {
  const res = await agent.post('/api/v1/booking-resources').send(body).expect(201);
  return BookingResourceSchema.parse(res.body);
}

async function listResources(agent: Agent) {
  const res = await agent.get('/api/v1/booking-resources').expect(200);
  return BookingResourceListSchema.parse(res.body).items;
}

function errorCode(res: request.Response): string {
  return ErrorResponseSchema.parse(res.body).error.code;
}

let salon: Owner;
let salonAgent: Agent;
let haircutId: string;
let defaultResourceId: string;
let room2ResourceId: string;

beforeAll(async () => {
  salon = await fixtures.registerOwner(app, 'cal-salon');
  await salon.agent
    .patch('/api/v1/ai-config')
    .send({
      businessHours: ALL_WEEK,
      businessAddress: '1 Abovyan St, Yerevan',
      googleMapsUrl: 'https://maps.google.com/?q=Abovyan+1',
    })
    .expect(200);
  haircutId = (await createService(salon.agent, "Կանացի սանրվածք / Women's haircut", 60, 12_000))
    .id;
  const resources = await listResources(salon.agent);
  expect(resources).toHaveLength(1); // default resource created at registration
  defaultResourceId = resources[0]?.id ?? '';
  salonAgent = (await fixtures.addMemberAndLogin(app, salon.me.tenant.id, 'AGENT', 'cal-agent'))
    .agent;
});

afterAll(async () => {
  await fixtures.cleanup();
  await closeRedis(redis);
});

/** Starts the flow; `cookie` is the `name=value` pair the browser would send back. */
async function startOAuth(agent: Agent) {
  const res = await agent.post('/api/v1/integrations/google/connect-url').expect(200);
  const setCookie = getSetCookieHeader(res, OAUTH_BROWSER_COOKIE) ?? '';
  const { url } = ConnectUrlResponseSchema.parse(res.body);
  return { url, setCookie, cookie: setCookie.split(';')[0] ?? '' };
}

describe('Google Calendar OAuth is bound to the browser that started it', () => {
  const FAILED = 'http://localhost:3000/bookings?calendar=error';
  const CONNECTED = 'http://localhost:3000/bookings?calendar=connected';
  const callback = async (url: string, cookie?: string) => {
    const req = request(app).get(url);
    const res = await (cookie === undefined ? req : req.set('Cookie', cookie));
    expect(res.status).toBe(302);
    // Never cleared: another tab may still be finishing its own flow.
    expect(getSetCookieHeader(res, OAUTH_BROWSER_COOKIE)).toBeUndefined();
    return z.string().parse(res.headers.location);
  };
  const connections = (tenantId: string) =>
    withTenantContext(tenantId, (tx) =>
      tx.channelConnection.count({ where: { type: 'GOOGLE_CALENDAR' } }),
    );

  it('sets a scoped HttpOnly cookie, Secure in production', async () => {
    const owner = await fixtures.registerOwner(app, 'oauth-cookie');
    const { setCookie } = await startOAuth(owner.agent);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toContain('Path=/api/v1/integrations/google;');
    expect(setCookie).toContain('Max-Age=600;');
    expect(setCookie).not.toMatch(/Secure/i);

    const secureApp = buildTestApp({ secureCookies: true });
    const login = await request(secureApp)
      .post('/api/v1/auth/login')
      .send({ email: owner.email, password: TEST_PASSWORD })
      .expect(200);
    const res = await request(secureApp)
      .post('/api/v1/integrations/google/connect-url')
      .set('Cookie', `${AUTH_COOKIE.ACCESS}=${getSetCookie(login, AUTH_COOKIE.ACCESS) ?? ''}`)
      .expect(200);
    expect(getSetCookieHeader(res, OAUTH_BROWSER_COOKIE)).toMatch(/; Secure/i);
  });

  it('rejects a victim without the cookie or with the cookie of another browser', async () => {
    const attacker = await fixtures.registerOwner(app, 'oauth-attacker');
    const victim = await fixtures.registerOwner(app, 'oauth-victim');
    const victimFlow = await startOAuth(victim.agent);
    const candidates = [undefined, victimFlow.cookie, `${OAUTH_BROWSER_COOKIE}=not-a-token`];
    for (const cookie of candidates) {
      const { url, cookie: own } = await startOAuth(attacker.agent);
      expect(await callback(url, cookie)).toBe(FAILED);
      // The state is spent, so the link cannot be tried again.
      expect(await callback(url, own)).toBe(FAILED);
    }
    expect(await connections(attacker.me.tenant.id)).toBe(0);
  });

  it('lets two tabs of one browser finish, renewing the shared cookie', async () => {
    const owner = await fixtures.registerOwner(app, 'oauth-tabs');
    const first = await startOAuth(owner.agent);
    const second = await startOAuth(owner.agent);
    expect(second.cookie).toBe(first.cookie);
    expect(second.setCookie).toContain('Max-Age=600;');
    expect(await callback(first.url, first.cookie)).toBe(CONNECTED);
    expect(await callback(second.url, second.cookie)).toBe(CONNECTED);
  });

  it('rejects a state saved by a release without browser binding', async () => {
    const owner = await fixtures.registerOwner(app, 'oauth-old-state');
    const { url, cookie } = await startOAuth(owner.agent);
    const state = new URL(url, 'http://x').searchParams.get('state') ?? '';
    const key = oauthStateRedisKey(state.split('.')[0] ?? '');
    const payload = { tenantId: owner.me.tenant.id, userId: owner.me.user.id };
    await redis.set(key, JSON.stringify(payload), 'EX', 60);
    expect(await callback(url, cookie)).toBe(FAILED);
    expect(await connections(owner.me.tenant.id)).toBe(0);
  });
});

describe('Google Calendar OAuth (mock provider, real Redis state)', () => {
  it('forbids AGENTs from starting the OAuth flow', async () => {
    const res = await salonAgent.post('/api/v1/integrations/google/connect-url');
    expect(res.status).toBe(403);
  });

  it('accepts a signed state exactly once, rejects replay and tampering, and stores ciphertext only', async () => {
    const before = GoogleCalendarStatusSchema.parse(
      (await salonAgent.get('/api/v1/integrations/google/status').expect(200)).body,
    );
    expect(before).toMatchObject({ connected: false, mode: 'mock', status: 'DISCONNECTED' });

    const { url, cookie } = await startOAuth(salon.agent);
    expect(url.startsWith('/api/v1/integrations/google/callback?')).toBe(true);
    const state = new URL(url, 'http://x').searchParams.get('state') ?? '';
    const nonce = state.split('.')[0] ?? '';
    expect(await redis.ttl(oauthStateRedisKey(nonce))).toBeGreaterThan(0);

    // Tampered signature: rejected and the stored nonce is NOT consumed.
    const tampered = url.replace(state, `${state.slice(0, -1)}${state.endsWith('A') ? 'B' : 'A'}`);
    const bad = await request(app).get(tampered).set('Cookie', cookie);
    expect(bad.status).toBe(302);
    expect(bad.headers.location).toBe('http://localhost:3000/bookings?calendar=error');

    // No session cookie needed: the state binds the tenant, the OAuth cookie the browser.
    const ok = await request(app).get(url).set('Cookie', cookie);
    expect(ok.status).toBe(302);
    expect(ok.headers.location).toBe('http://localhost:3000/bookings?calendar=connected');
    expect(await redis.exists(oauthStateRedisKey(nonce))).toBe(0);

    const replay = await request(app).get(url).set('Cookie', cookie);
    expect(replay.headers.location).toBe('http://localhost:3000/bookings?calendar=error');

    const row = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.channelConnection.findFirstOrThrow({ where: { type: 'GOOGLE_CALENDAR' } }),
    );
    expect(row.status).toBe('CONNECTED');
    expect(row.externalAccountId).toBe(salon.me.tenant.id);
    const stored = row.encryptedCredentials ?? '';
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain('mock-access');
    expect(stored).not.toContain('mock-refresh');
    const decrypted = z
      .object({ accessToken: z.string(), refreshToken: z.string() })
      .parse(JSON.parse(TEST_TOKEN_CIPHER.decrypt(stored)));
    expect(decrypted.accessToken).toMatch(/^mock-access-/);

    const after = GoogleCalendarStatusSchema.parse(
      (await salonAgent.get('/api/v1/integrations/google/status').expect(200)).body,
    );
    expect(after).toMatchObject({
      connected: true,
      status: 'CONNECTED',
      calendarId: 'primary',
      calendarsCount: 2,
    });

    const calendars = await salon.agent.get('/api/v1/integrations/google/calendars').expect(200);
    expect(calendars.body).toMatchObject({ selectedCalendarId: 'primary' });
    await salon.agent
      .patch('/api/v1/integrations/google/calendar')
      .send({ calendarId: 'nope' })
      .expect(400);
  });

  it('keeps Google busy time per resource: the lunch block only blocks resources on that calendar', async () => {
    room2ResourceId = (
      await createResource(salon.agent, {
        name: 'Room 2',
        kind: 'ROOM',
        googleCalendarId: 'room-2',
      })
    ).id;
    const res = await salon.agent
      .get('/api/v1/bookings/availability')
      .query({ serviceId: haircutId, date: day(2) })
      .expect(200);
    const availability = AvailabilityResponseSchema.parse(res.body);
    if (availability.mode === 'MULTI_DAY') throw new Error('expected hourly');
    const lunch = availability.slots.find((s) => s.startAt === at(day(2), '13:00'));
    expect(lunch?.resourceIds).toEqual([room2ResourceId]);
    const morning = availability.slots.find((s) => s.startAt === at(day(2), '10:00'));
    expect(morning?.resourceIds.sort()).toEqual([defaultResourceId, room2ResourceId].sort());
  });
});

describe('POST /bookings — zero double-booking', () => {
  it('lets exactly one of two concurrent identical requests win (201 + 409 SLOT_UNAVAILABLE)', async () => {
    const body = {
      serviceId: haircutId,
      resourceId: defaultResourceId,
      startAt: at(day(2), '10:00'),
      customerName: 'Concurrent',
    };
    const [a, b] = await Promise.all([
      salon.agent.post('/api/v1/bookings').send(body),
      salon.agent.post('/api/v1/bookings').send(body),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser = a.status === 409 ? a : b;
    expect(errorCode(loser)).toBe('SLOT_UNAVAILABLE');
    const winner = BookingSchema.parse((a.status === 201 ? a : b).body);
    expect(winner).toMatchObject({
      status: 'CONFIRMED',
      bookingMode: 'HOURLY',
      resourceId: defaultResourceId,
      estimatedValueMinor: 12_000,
      bookedBy: 'HUMAN',
      calendarSyncStatus: 'SYNCED',
    });
    expect(reminders.scheduled.some((r) => r.bookingId === winner.id)).toBe(true);
    const row = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id: winner.id } }),
    );
    expect(row.externalCalendarEventId).toMatch(/^mock_evt_/);
  });

  it('returns the original booking for an idempotent retry', async () => {
    const body = {
      serviceId: haircutId,
      resourceId: defaultResourceId,
      startAt: at(day(2), '15:00'),
      customerName: 'Retry',
      idempotencyKey: 'client-retry-key-0001',
    };
    const first = await salon.agent.post('/api/v1/bookings').send(body).expect(201);
    const second = await salon.agent.post('/api/v1/bookings').send(body).expect(200);
    expect(second.body).toMatchObject({ id: BookingSchema.parse(first.body).id });
  });

  it('rejects slots outside working hours and inside the lunch block', async () => {
    const late = await salon.agent.post('/api/v1/bookings').send({
      serviceId: haircutId,
      startAt: at(day(2), '17:30'),
      customerName: 'Late',
    });
    expect(late.status).toBe(409);
    const lunch = await salon.agent.post('/api/v1/bookings').send({
      serviceId: haircutId,
      resourceId: defaultResourceId,
      startAt: at(day(2), '13:00'),
      customerName: 'Lunch',
    });
    expect(errorCode(lunch)).toBe('SLOT_UNAVAILABLE');
  });
});

describe('reschedule & cancel', () => {
  it('cancel frees the slot immediately; reschedule atomically moves the lock', async () => {
    const book = (time: string, name: string) =>
      salon.agent.post('/api/v1/bookings').send({
        serviceId: haircutId,
        resourceId: defaultResourceId,
        startAt: at(day(3), time),
        customerName: name,
      });
    const first = BookingSchema.parse((await book('10:00', 'First')).body);

    const cancelled = await salonAgent
      .patch(`/api/v1/bookings/${first.id}/cancel`)
      .send({})
      .expect(200);
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED' });
    expect(reminders.cancelled).toContain(first.id);
    const again = BookingSchema.parse((await book('10:00', 'Second')).body);
    expect(again.status).toBe('CONFIRMED');

    const moved = await salon.agent
      .patch(`/api/v1/bookings/${again.id}/reschedule`)
      .send({ startAt: at(day(3), '11:00') })
      .expect(200);
    expect(moved.body).toMatchObject({
      startAt: at(day(3), '11:00'),
      resourceId: defaultResourceId,
    });

    expect((await book('10:00', 'Freed')).status).toBe(201);
    const taken = await book('11:00', 'Taken');
    expect(errorCode(taken)).toBe('SLOT_UNAVAILABLE');
  });
});

describe('reminder worker processor', () => {
  it('dispatches only for CONFIRMED bookings whose start time is unchanged', async () => {
    const booking = BookingSchema.parse(
      (
        await salon.agent.post('/api/v1/bookings').send({
          serviceId: haircutId,
          resourceId: defaultResourceId,
          startAt: at(day(4), '12:00'),
          customerName: 'Reminder',
        })
      ).body,
    );
    const dispatcher = createLoggingReminderDispatcher(logger);
    const payload = {
      tenantId: salon.me.tenant.id,
      bookingId: booking.id,
      kind: '24h' as const,
      startAt: booking.startAt,
      correlationId: 'reminder-test',
    };
    expect(await processReminderJob(payload, { dispatcher })).toEqual({ status: 'sent' });
    const audits = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.auditLog.count({ where: { action: 'booking.reminder.sent', resourceId: booking.id } }),
    );
    expect(audits).toBe(1);
    expect(
      await processReminderJob({ ...payload, startAt: at(day(4), '13:00') }, { dispatcher }),
    ).toEqual({ status: 'skipped', reason: 'rescheduled' });
    await salon.agent.patch(`/api/v1/bookings/${booking.id}/cancel`).send({}).expect(200);
    expect(await processReminderJob(payload, { dispatcher })).toEqual({
      status: 'skipped',
      reason: 'not_confirmed',
    });
  });
});

describe('TABLE mode (restaurant)', () => {
  let resto: Owner;
  let dinnerId: string;
  let table2: string;
  let table4: string;

  beforeAll(async () => {
    resto = await fixtures.registerOwner(app, 'cal-resto');
    await resto.agent
      .patch('/api/v1/ai-config')
      .send({ businessHours: ALL_WEEK, bookingMode: 'TABLE' })
      .expect(200);
    dinnerId = (await createService(resto.agent, 'Dinner', 120, 0)).id;
    const [defaultRes] = await listResources(resto.agent);
    await resto.agent.delete(`/api/v1/booking-resources/${defaultRes?.id ?? ''}`).expect(200);
    table2 = (await createResource(resto.agent, { name: 'Table 2', kind: 'TABLE', capacity: 2 }))
      .id;
    table4 = (await createResource(resto.agent, { name: 'Table 4', kind: 'TABLE', capacity: 4 }))
      .id;
  });

  it('seats parties at the smallest fitting table and rejects parties no table can host', async () => {
    const book = (partySize: number) =>
      resto.agent.post('/api/v1/bookings').send({
        serviceId: dinnerId,
        startAt: at(day(2), '12:00'),
        partySize,
        customerName: `Party of ${String(partySize)}`,
      });
    const three = BookingSchema.parse((await book(3)).body);
    expect(three).toMatchObject({ bookingMode: 'TABLE', resourceId: table4, partySize: 3 });
    expect(three.calendarSyncStatus).toBe('NOT_CONNECTED');

    expect(errorCode(await book(4))).toBe('SLOT_UNAVAILABLE'); // only Table 4 fits, now busy
    expect(errorCode(await book(7))).toBe('SLOT_UNAVAILABLE'); // exceeds max capacity
    const two = BookingSchema.parse((await book(2)).body);
    expect(two.resourceId).toBe(table2);

    const res = await resto.agent
      .get('/api/v1/bookings/availability')
      .query({ serviceId: dinnerId, date: day(2), partySize: 3 })
      .expect(200);
    const availability = AvailabilityResponseSchema.parse(res.body);
    expect(availability.mode).toBe('TABLE');
    if (availability.mode === 'MULTI_DAY') throw new Error('expected table mode');
    expect(availability.slots.some((s) => s.startAt === at(day(2), '12:00'))).toBe(false);
  });
});

describe('MULTI_DAY mode (hotel)', () => {
  let hotel: Owner;
  let roomServiceId: string;
  let roomId: string;

  beforeAll(async () => {
    hotel = await fixtures.registerOwner(app, 'cal-hotel');
    await hotel.agent.patch('/api/v1/ai-config').send({ bookingMode: 'MULTI_DAY' }).expect(200);
    roomServiceId = (await createService(hotel.agent, 'Standard double', 1440, 50_000)).id;
    roomId = (await createResource(hotel.agent, { name: 'Room 101', kind: 'ROOM', capacity: 2 }))
      .id;
  });

  const stay = (checkInDate: string, checkOutDate: string) =>
    hotel.agent.post('/api/v1/bookings').send({
      serviceId: roomServiceId,
      checkInDate,
      checkOutDate,
      adultsCount: 2,
      customerName: 'Guest',
    });

  it('prices nights × rate, blocks overlapping stays and allows same-day turnover', async () => {
    const quote = AvailabilityResponseSchema.parse(
      (
        await hotel.agent
          .get('/api/v1/bookings/availability')
          .query({ serviceId: roomServiceId, checkIn: day(10), checkOut: day(13), adults: 2 })
          .expect(200)
      ).body,
    );
    expect(quote).toMatchObject({
      mode: 'MULTI_DAY',
      nightsCount: 3,
      totalPriceMinor: 150_000,
      available: true,
    });

    const first = BookingSchema.parse((await stay(day(10), day(13))).body);
    expect(first).toMatchObject({
      bookingMode: 'MULTI_DAY',
      resourceId: roomId,
      estimatedValueMinor: 150_000,
      startAt: at(day(10), '14:00'),
      endAt: at(day(13), '12:00'),
      adultsCount: 2,
    });
    expect(errorCode(await stay(day(12), day(14)))).toBe('SLOT_UNAVAILABLE');
    expect((await stay(day(13), day(15))).status).toBe(201); // 12:00 out / 14:00 in
    expect((await stay(day(20), day(20))).status).toBe(400);
    expect((await stay(day(20), day(90))).status).toBe(400);
  });

  it('enforces room capacity from adults + children, or from partySize alone', async () => {
    const book = (guests: Record<string, number>) =>
      hotel.agent.post('/api/v1/bookings').send({
        serviceId: roomServiceId,
        checkInDate: day(30),
        checkOutDate: day(32),
        customerName: 'Family',
        ...guests,
      });
    // Room 101 hosts 2: three guests fit nowhere, however they are counted.
    expect(errorCode(await book({ adultsCount: 2, childrenCount: 1 }))).toBe('SLOT_UNAVAILABLE');
    expect(errorCode(await book({ partySize: 3 }))).toBe('SLOT_UNAVAILABLE');
    const ok = await book({ adultsCount: 1, childrenCount: 1 });
    expect(ok.status).toBe(201);
    expect(BookingSchema.parse(ok.body)).toMatchObject({ adultsCount: 1, childrenCount: 1 });
  });
});

describe('cross-tenant isolation (RLS + explicit tenant filters)', () => {
  it("never exposes or mutates another tenant's bookings or resources", async () => {
    const other = await fixtures.registerOwner(app, 'cal-other');
    const target = BookingSchema.parse(
      (
        await salon.agent.post('/api/v1/bookings').send({
          serviceId: haircutId,
          resourceId: defaultResourceId,
          startAt: at(day(5), '10:00'),
          customerName: 'Private',
        })
      ).body,
    );
    const page = BookingPageSchema.parse(
      (await other.agent.get('/api/v1/bookings').expect(200)).body,
    );
    expect(page.items.some((b) => b.id === target.id)).toBe(false);
    expect((await other.agent.patch(`/api/v1/bookings/${target.id}/cancel`).send({})).status).toBe(
      404,
    );
    expect(
      (
        await other.agent
          .patch(`/api/v1/bookings/${target.id}/reschedule`)
          .send({ startAt: at(day(5), '11:00') })
      ).status,
    ).toBe(404);
    expect(
      (
        await other.agent
          .patch(`/api/v1/booking-resources/${defaultResourceId}`)
          .send({ name: 'x' })
      ).status,
    ).toBe(404);
    expect(
      (
        await other.agent
          .get('/api/v1/bookings/availability')
          .query({ serviceId: haircutId, date: day(5) })
      ).status,
    ).toBe(404);
    const still = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id: target.id } }),
    );
    expect(still.status).toBe('CONFIRMED');
  });
});

describe('AI sandbox end-to-end booking (MockLlmProvider + real tools)', () => {
  it('books from an Armenian-translit message, reports telemetry, updates dashboard and availability', async () => {
    const summary = async () =>
      DashboardSummaryResponseSchema.parse(
        (await salon.agent.get('/api/v1/dashboard/summary').expect(200)).body,
      );
    const before = await summary();
    const conv = SandboxConversationSchema.parse(
      (await salon.agent.post('/api/v1/sandbox/conversations').expect(201)).body,
    );
    const res = await salon.agent
      .post(`/api/v1/sandbox/conversations/${conv.id}/messages`)
      .send({ body: 'uzum em grancvel kanaci sanrvacq vaxy 15:00, anuns Anna e' })
      .expect(200);
    const body = SendSandboxMessageResponseSchema.parse(res.body);
    expect(body.telemetry.bookingAction).toMatchObject({
      action: 'booked',
      startAt: at(day(1), '15:00'),
      bookingMode: 'HOURLY',
      calendarSynced: true,
    });
    expect(body.assistantMessage.body).toMatch(/[Ա-և]/);
    expect(body.assistantMessage.body).toContain('1 Abovyan St, Yerevan');
    expect(body.assistantMessage.body).toContain('https://maps.google.com/?q=Abovyan+1');

    const bookingId = body.telemetry.bookingAction?.bookingId ?? '';
    const row = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { contact: true } }),
    );
    expect(row).toMatchObject({ status: 'CONFIRMED', bookedBy: 'AI', conversationId: conv.id });
    expect(row.contact.displayName).toBe('Anna');

    const after = await summary();
    expect(after.bookings.totalThisMonth - before.bookings.totalThisMonth).toBe(1);
    expect(after.bookings.estimatedRevenueMinor - before.bookings.estimatedRevenueMinor).toBe(
      12_000,
    );

    const availability = AvailabilityResponseSchema.parse(
      (
        await salon.agent
          .get('/api/v1/bookings/availability')
          .query({ serviceId: haircutId, date: day(1) })
          .expect(200)
      ).body,
    );
    if (availability.mode === 'MULTI_DAY') throw new Error('expected hourly');
    const slot = availability.slots.find((s) => s.startAt === at(day(1), '15:00'));
    expect(slot?.resourceIds ?? []).not.toContain(row.resourceId);

    // Same conversation: cancel through the AI, scoped to this contact's booking.
    const cancel = SendSandboxMessageResponseSchema.parse(
      (
        await salon.agent
          .post(`/api/v1/sandbox/conversations/${conv.id}/messages`)
          .send({ body: 'cancel my booking' })
          .expect(200)
      ).body,
    );
    expect(cancel.telemetry.bookingAction).toMatchObject({ action: 'cancelled', bookingId });
  });
});

describe('token refresh lifecycle', () => {
  it('keeps the stored refresh token when a re-consent omits it, and survives unreadable credentials', async () => {
    const owner = await fixtures.registerOwner(app, 'cal-reauth');
    const actor = { tenantId: owner.me.tenant.id, userId: owner.me.user.id };
    const service = createCalendarConnectionService({
      provider: new MockCalendarProvider(),
      cipher: TEST_TOKEN_CIPHER,
      logger,
      now: () => new Date(),
    });
    const tokens = (accessToken: string, refreshToken: string | null) => ({
      accessToken,
      refreshToken,
      expiresAt: new Date(Date.now() + 3_600_000),
      scope: null,
    });
    const stored = async () => {
      const row = await withTenantContext(actor.tenantId, (tx) =>
        tx.channelConnection.findFirstOrThrow({ where: { type: 'GOOGLE_CALENDAR' } }),
      );
      if (row.encryptedCredentials === null) throw new Error('expected credentials');
      return z
        .object({ accessToken: z.string(), refreshToken: z.string().nullable() })
        .parse(JSON.parse(TEST_TOKEN_CIPHER.decrypt(row.encryptedCredentials)));
    };

    await service.saveConnection(actor, tokens('access-1', 'rt-1'), null, 'corr-reauth-1');
    await service.saveConnection(actor, tokens('access-2', null), null, 'corr-reauth-2');
    expect(await stored()).toEqual({ accessToken: 'access-2', refreshToken: 'rt-1' });

    await withTenantContext(actor.tenantId, (tx) =>
      tx.channelConnection.updateMany({
        where: { type: 'GOOGLE_CALENDAR' },
        data: { encryptedCredentials: 'v1:not:a:valid-blob' },
      }),
    );
    await service.saveConnection(actor, tokens('access-3', null), null, 'corr-reauth-3');
    expect(await stored()).toEqual({ accessToken: 'access-3', refreshToken: null });
  });

  it('skips the provider refresh when another caller already refreshed (stale snapshot)', async () => {
    const tenantId = salon.me.tenant.id;
    const staleCredentials = JSON.stringify({
      accessToken: 'stale',
      refreshToken: 'refresh-1',
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      scope: null,
    });
    await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.updateMany({
        where: { type: 'GOOGLE_CALENDAR' },
        data: { encryptedCredentials: TEST_TOKEN_CIPHER.encrypt(staleCredentials) },
      }),
    );
    // Caller A refreshes and commits the new token.
    const first = createCalendarConnectionService({
      provider: new MockCalendarProvider(),
      cipher: TEST_TOKEN_CIPHER,
      logger,
      now: () => new Date(),
    });
    const fresh = await first.withValidGoogleAccessToken(tenantId, (t) => Promise.resolve(t));
    expect(fresh).toMatch(/^mock-access-/);

    // Caller B read the row before A committed: its first decrypt yields the
    // stale snapshot, and no refresh is in flight any more. The single-flight
    // body must re-read the row and reuse A's token instead of refreshing again.
    let decrypts = 0;
    const snapshotCipher: TokenCipher = {
      encrypt: (plaintext) => TEST_TOKEN_CIPHER.encrypt(plaintext),
      decrypt: (payload) => {
        decrypts += 1;
        return decrypts === 1 ? staleCredentials : TEST_TOKEN_CIPHER.decrypt(payload);
      },
    };
    let refreshCalls = 0;
    const counting = new MockCalendarProvider();
    const originalRefresh = counting.refreshAccessToken.bind(counting);
    counting.refreshAccessToken = async () => {
      refreshCalls += 1;
      return originalRefresh();
    };
    const late = createCalendarConnectionService({
      provider: counting,
      cipher: snapshotCipher,
      logger,
      now: () => new Date(),
    });
    const token = await late.withValidGoogleAccessToken(tenantId, (t) => Promise.resolve(t));
    expect(refreshCalls).toBe(0);
    expect(token).toBe(fresh);
  });

  it('deduplicates concurrent refreshes and marks REVOKED on invalid_grant', async () => {
    const tenantId = salon.me.tenant.id;
    const expire = () =>
      withTenantContext(tenantId, (tx) =>
        tx.channelConnection.updateMany({
          where: { type: 'GOOGLE_CALENDAR' },
          data: {
            encryptedCredentials: TEST_TOKEN_CIPHER.encrypt(
              JSON.stringify({
                accessToken: 'stale',
                refreshToken: 'refresh-1',
                expiresAt: new Date(Date.now() - 1_000).toISOString(),
                scope: null,
              }),
            ),
          },
        }),
      );
    await expire();

    let refreshCalls = 0;
    const counting = new MockCalendarProvider();
    const originalRefresh = counting.refreshAccessToken.bind(counting);
    counting.refreshAccessToken = async () => {
      refreshCalls += 1;
      return originalRefresh();
    };
    const service = createCalendarConnectionService({
      provider: counting,
      cipher: TEST_TOKEN_CIPHER,
      logger,
      now: () => new Date(),
    });
    const tokens = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.withValidGoogleAccessToken(tenantId, (t) => Promise.resolve(t)),
      ),
    );
    expect(refreshCalls).toBe(1);
    expect(new Set(tokens).size).toBe(1);
    expect(tokens[0]).toMatch(/^mock-access-/);

    await expire();
    const revoking = new MockCalendarProvider();
    revoking.refreshAccessToken = () =>
      Promise.reject(new CalendarProviderError('invalid_grant', 'revoked'));
    const revokingService = createCalendarConnectionService({
      provider: revoking,
      cipher: TEST_TOKEN_CIPHER,
      logger,
      now: () => new Date(),
    });
    await expect(
      revokingService.withValidGoogleAccessToken(tenantId, (t) => Promise.resolve(t)),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const status = GoogleCalendarStatusSchema.parse(
      (await salon.agent.get('/api/v1/integrations/google/status').expect(200)).body,
    );
    expect(status).toMatchObject({ connected: false, status: 'REVOKED' });

    await salon.agent.delete('/api/v1/integrations/google').expect(200);
    const row = await withTenantContext(tenantId, (tx) =>
      tx.channelConnection.findFirstOrThrow({ where: { type: 'GOOGLE_CALENDAR' } }),
    );
    expect(row).toMatchObject({ status: 'DISCONNECTED', encryptedCredentials: null });
  });
});
