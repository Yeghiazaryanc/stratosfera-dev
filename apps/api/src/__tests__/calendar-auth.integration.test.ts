import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type CalendarEventLite,
  ConnectUrlResponseSchema,
  type CalendarSyncJobPayload,
  ErrorResponseSchema,
  GoogleCalendarStatusSchema,
  ServiceSchema,
  addLocalDays,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import type { CalendarSyncScheduler } from '../modules/bookings/calendar-sync-queue';
import { resyncAfterReconnect } from '../modules/bookings/calendar-resync';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
import {
  type CalendarEventInput,
  type CalendarProvider,
  CalendarProviderError,
  type OAuthTokens,
  type ProviderCalendar,
} from '../modules/calendar/calendar-provider';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import { TEST_TOKEN_CIPHER, TestFixtures, buildTestApp } from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const now = () => new Date();
const TZ = 'Asia/Yerevan';

/** Mock Google with scripted read / refresh failures. */
class FlakyCalendarProvider implements CalendarProvider {
  readonly mode = 'mock' as const;
  private readonly base = new MockCalendarProvider();
  listEventsFailure: CalendarProviderError | null = null;
  refreshFailure: CalendarProviderError | null = null;
  listEventsCalls = 0;
  refreshCalls = 0;

  buildAuthorizationUrl(state: string): string {
    return this.base.buildAuthorizationUrl(state);
  }
  exchangeCode(): Promise<OAuthTokens> {
    return this.base.exchangeCode();
  }
  refreshAccessToken(): Promise<OAuthTokens> {
    this.refreshCalls += 1;
    if (this.refreshFailure !== null) return Promise.reject(this.refreshFailure);
    return Promise.resolve({
      accessToken: `refreshed-${String(this.refreshCalls)}`,
      refreshToken: null,
      expiresAt: new Date(Date.now() + 3_600_000),
      scope: null,
    });
  }
  listCalendars(): Promise<ProviderCalendar[]> {
    return this.base.listCalendars();
  }
  listEvents(): Promise<CalendarEventLite[]> {
    this.listEventsCalls += 1;
    if (this.listEventsFailure !== null) return Promise.reject(this.listEventsFailure);
    return Promise.resolve([]);
  }
  findEventByBookingId(): Promise<string | null> {
    return Promise.resolve(null);
  }
  createEvent(t: string, c: string, e: CalendarEventInput): Promise<{ eventId: string }> {
    return this.base.createEvent(t, c, e);
  }
  updateEvent(): Promise<void> {
    return Promise.resolve();
  }
  deleteEvent(): Promise<void> {
    return Promise.resolve();
  }
}

const provider = new FlakyCalendarProvider();
const mail = new MockEmailProvider();
const syncJobs: CalendarSyncJobPayload[] = [];
const calendarSync: CalendarSyncScheduler = {
  enqueue(payload) {
    syncJobs.push(payload);
    return Promise.resolve();
  },
  close: () => Promise.resolve(),
};
const app = buildTestApp({
  calendarProvider: provider,
  emailProvider: mail,
  calendarSyncScheduler: calendarSync,
});
const fixtures = new TestFixtures();
const calendarService = createCalendarConnectionService({
  provider,
  cipher: TEST_TOKEN_CIPHER,
  logger,
  now,
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
});

const unauthorized = () => new CalendarProviderError('unauthorized', 'scripted 401');

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
let owner: Owner;
let tenantId: string;
let adminEmail: string;
let agentEmail: string;
let serviceId: string;

async function connect(): Promise<void> {
  await calendarService.saveConnection(
    { tenantId, userId: owner.me.user.id },
    {
      accessToken: 'fresh-access',
      refreshToken: 'refresh-1',
      expiresAt: new Date(Date.now() + 3_600_000),
      scope: null,
    },
    [{ id: 'primary', summary: 'Main', primary: true }],
    `corr-connect-${randomUUID()}`,
  );
}

async function connectionRow() {
  return withTenantContext(tenantId, (tx) =>
    tx.channelConnection.findFirstOrThrow({ where: { type: 'GOOGLE_CALENDAR' } }),
  );
}

function readEvents() {
  return calendarService.listEventsByCalendar(tenantId, {
    calendarIds: ['primary'],
    timeMin: new Date(),
    timeMax: new Date(Date.now() + 86_400_000),
    timezone: TZ,
  });
}

beforeAll(async () => {
  owner = await fixtures.registerOwner(app, 'cal-auth');
  tenantId = owner.me.tenant.id;
  adminEmail = (await fixtures.addMemberAndLogin(app, tenantId, 'ADMIN', 'cal-admin')).me.user
    .email;
  agentEmail = (await fixtures.addMemberAndLogin(app, tenantId, 'AGENT', 'cal-agent')).me.user
    .email;
  const svc = await owner.agent
    .post('/api/v1/services')
    .send({ name: 'Haircut', durationMinutes: 60, priceMinor: 5_000, currency: 'AMD' })
    .expect(201);
  serviceId = ServiceSchema.parse(svc.body).id;
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(async () => {
  provider.listEventsFailure = null;
  provider.refreshFailure = null;
  provider.listEventsCalls = 0;
  provider.refreshCalls = 0;
  mail.deliveries.length = 0;
  syncJobs.length = 0;
  await connect();
});

describe('transient Google failures fail closed', () => {
  it('a 5xx on events.list returns 503 to staff, keeps CONNECTED and sends no email', async () => {
    provider.listEventsFailure = new CalendarProviderError('http_error', 'scripted 503', {
      httpStatus: 503,
    });
    const date = addLocalDays(toLocalDate(new Date(), TZ), 2);
    const res = await owner.agent.get('/api/v1/bookings/availability').query({ serviceId, date });
    expect(res.status).toBe(503);
    expect(ErrorResponseSchema.parse(res.body).error.code).toBe('SERVICE_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toMatch(/scripted|stack/iu);
    const row = await connectionRow();
    expect(row.status).toBe('CONNECTED');
    expect(row.encryptedCredentials).not.toBeNull();
    expect(row.disconnectAlertSentAt).toBeNull();
    expect(mail.deliveries).toHaveLength(0);
  });
});

describe('auth failures', () => {
  it('401 + refresh invalid_grant → REVOKED, secrets wiped, metadata kept, ONE alert per manager across concurrent calls', async () => {
    provider.listEventsFailure = unauthorized();
    provider.refreshFailure = new CalendarProviderError('invalid_grant', 'scripted invalid_grant');
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => readEvents()));
    // A read that starts after another one marked the connection REVOKED sees no
    // active connection and resolves to null; every other read must reject.
    for (const r of results) {
      if (r.status === 'fulfilled') {
        expect(r.value).toBeNull();
      } else {
        expect(r.reason).toBeInstanceOf(AppError);
        expect(r.reason).toMatchObject({ code: 'CONFLICT' });
      }
    }
    expect(results.filter((r) => r.status === 'rejected').length).toBeGreaterThanOrEqual(1);
    const row = await connectionRow();
    expect(row.status).toBe('REVOKED');
    expect(row.encryptedCredentials).toBeNull();
    expect(row.metadata).toMatchObject({ calendarId: 'primary' });
    expect(row.authFailedAt).not.toBeNull();
    expect(row.disconnectAlertSentAt).not.toBeNull();

    // OWNER + ADMIN only (never AGENT), one email each, distinct idempotency keys.
    expect(mail.deliveries.map((d) => d.to).sort()).toEqual([owner.email, adminEmail].sort());
    expect(mail.deliveries.map((d) => d.to)).not.toContain(agentEmail);
    const keys = mail.deliveries.map((d) => d.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((k) => k?.startsWith(`calendar-alert-${row.id}-`) === true)).toBe(true);
    const audits = await withTenantContext(tenantId, (tx) =>
      tx.auditLog.count({ where: { action: 'calendar.auth_failed', resourceId: row.id } }),
    );
    expect(audits).toBeGreaterThanOrEqual(1);

    // The status endpoint drives the global banner.
    const status = GoogleCalendarStatusSchema.parse(
      (await owner.agent.get('/api/v1/integrations/google/status').expect(200)).body,
    );
    expect(status.status).toBe('REVOKED');
    expect(status.authFailedAt).not.toBeNull();
    // Later turns see no active connection → Safe Lead-Capture.
    expect(await calendarService.getActiveConnection(tenantId)).toBeNull();
  });

  it('a later failure in the same incident never emails again; reconnect ends the incident', async () => {
    // beforeEach reconnected: the claim is cleared.
    const reconnected = await connectionRow();
    expect(reconnected).toMatchObject({
      status: 'CONNECTED',
      disconnectAlertSentAt: null,
      authFailedAt: null,
    });

    // 401 twice with a working refresh → TOKEN_EXPIRED, new incident → new alert.
    provider.listEventsFailure = unauthorized();
    await expect(readEvents()).rejects.toBeInstanceOf(AppError);
    expect(provider.refreshCalls).toBe(1); // exactly one forced refresh, then give up
    expect((await connectionRow()).status).toBe('TOKEN_EXPIRED');
    expect(mail.deliveries).toHaveLength(2);

    // Same incident: reads now see no active connection (lead capture), and
    // every remaining Google path is refused without emailing again.
    await expect(readEvents()).resolves.toBeNull();
    await expect(
      calendarService.withValidGoogleAccessToken(tenantId, () => Promise.resolve(1)),
    ).rejects.toBeInstanceOf(AppError);
    expect(mail.deliveries).toHaveLength(2);
  });

  it('a single 401 that a forced refresh fixes stays CONNECTED without email', async () => {
    let calls = 0;
    provider.listEventsFailure = null;
    const original = provider.listEvents.bind(provider);
    provider.listEvents = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(unauthorized()) : original();
    };
    try {
      await expect(readEvents()).resolves.not.toBeNull();
    } finally {
      provider.listEvents = original;
    }
    expect((await connectionRow()).status).toBe('CONNECTED');
    expect(mail.deliveries).toHaveLength(0);
  });
});

describe('resync on reconnect', () => {
  async function insertBooking(opts: {
    start: Date;
    status?: 'CONFIRMED' | 'CANCELLED';
    sync: 'NOT_CONNECTED' | 'PENDING_SYNC' | 'SYNCED' | 'FAILED';
  }): Promise<string> {
    const id = randomUUID();
    const end = new Date(opts.start.getTime() + 3_600_000);
    await withTenantContext(tenantId, async (tx) => {
      const resource = await tx.bookingResource.findFirstOrThrow({ select: { id: true } });
      const contact = await tx.contact.create({
        data: { tenantId, channelType: 'MANUAL', externalUserId: `t:${randomUUID()}` },
      });
      await tx.$executeRaw`
        INSERT INTO bookings (id, tenant_id, contact_id, resource_id, status, start_at, end_at,
                              calendar_sync_status, idempotency_key, updated_at)
        VALUES (${id}::uuid, ${tenantId}::uuid, ${contact.id}::uuid, ${resource.id}::uuid,
                ${opts.status ?? 'CONFIRMED'}::"BookingStatus", ${opts.start}, ${end},
                ${opts.sync}, ${`raw:${randomUUID()}`}, now())`;
    });
    return id;
  }

  it('enqueues only future CONFIRMED PENDING_SYNC / NOT_CONNECTED bookings within 90 days, oldest first', async () => {
    const day = (n: number, time = '10:00') =>
      zonedDateTimeToUtc(addLocalDays(toLocalDate(new Date(), TZ), n), time, TZ);
    const later = await insertBooking({ start: day(5), sync: 'PENDING_SYNC' });
    const sooner = await insertBooking({ start: day(2), sync: 'NOT_CONNECTED' });
    const synced = await insertBooking({ start: day(3), sync: 'SYNCED' });
    const past = await insertBooking({ start: day(-2), sync: 'NOT_CONNECTED' });
    const far = await insertBooking({ start: day(120), sync: 'PENDING_SYNC' });
    const cancelled = await insertBooking({
      start: day(4),
      status: 'CANCELLED',
      sync: 'PENDING_SYNC',
    });

    const result = await resyncAfterReconnect(
      { calendarSync, logger, now },
      tenantId,
      'corr-resync',
    );
    const ids = syncJobs.map((j) => j.bookingId);
    expect(ids.indexOf(sooner)).toBeLessThan(ids.indexOf(later));
    expect(ids).toEqual(expect.arrayContaining([sooner, later]));
    for (const excluded of [synced, past, far, cancelled]) expect(ids).not.toContain(excluded);
    expect(result.enqueued).toBe(ids.length);
    expect(
      syncJobs.every((j) => j.tenantId === tenantId && j.correlationId === 'corr-resync'),
    ).toBe(true);

    const statuses = await withTenantContext(tenantId, (tx) =>
      tx.booking.findMany({
        where: { id: { in: [sooner, past] } },
        select: { id: true, calendarSyncStatus: true },
      }),
    );
    expect(statuses.find((s) => s.id === sooner)?.calendarSyncStatus).toBe('PENDING_SYNC');
    expect(statuses.find((s) => s.id === past)?.calendarSyncStatus).toBe('NOT_CONNECTED');
  });

  it('the OAuth callback triggers the resync after saving the connection', async () => {
    const day = zonedDateTimeToUtc(addLocalDays(toLocalDate(new Date(), TZ), 6), '12:00', TZ);
    const pending = await insertBooking({ start: day, sync: 'NOT_CONNECTED' });
    const urlRes = await owner.agent.post('/api/v1/integrations/google/connect-url').expect(200);
    const url = new URL(ConnectUrlResponseSchema.parse(urlRes.body).url, 'http://localhost');
    const callback = await owner.agent
      .get('/api/v1/integrations/google/callback')
      .query(Object.fromEntries(url.searchParams));
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toContain('calendar=connected');
    expect(syncJobs.map((j) => j.bookingId)).toContain(pending);
  });
});
