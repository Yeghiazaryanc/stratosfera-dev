import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  BookingResourceSchema,
  type CalendarEventLite,
  type CalendarSyncJobPayload,
  ServiceSchema,
  addLocalDays,
  toLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type CalendarEventInput,
  type CalendarProvider,
  CalendarProviderError,
  type OAuthTokens,
  type ProviderCalendar,
} from '../modules/calendar/calendar-provider';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { type BookingActor, createBookingService } from '../modules/bookings/booking.service';
import { resyncAfterReconnect } from '../modules/bookings/calendar-resync';
import {
  type CalendarSyncJobRef,
  type CalendarSyncScheduler,
  calendarSyncJobId,
  createCalendarSyncScheduler,
} from '../modules/bookings/calendar-sync-queue';
import {
  CALENDAR_SYNC_ABANDONED_ALERT,
  CALENDAR_SYNC_MAX_SWEEPS,
  calendarSweepBackoffMinutes,
  processCalendarSyncSweep,
} from '../modules/bookings/calendar-sync-sweeper';
import { processCalendarSyncJob } from '../modules/bookings/calendar-sync-worker';
import { createLogger } from '../lib/logger';
import {
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createCapturingLogger,
  createRecordingReminderScheduler,
} from './helpers/test-app';

const logger = createLogger({ level: 'silent' });
const now = () => new Date();
const TZ = 'Asia/Yerevan';
const MAIN = 'primary';
const OTHER = 'room-2';

interface StoredEvent {
  bookingId: string;
  startAt: string;
}

type Operation = 'create' | 'update' | 'delete' | 'find';

/** Google with memory: what matters is which events exist at the end. */
class FakeGoogle implements CalendarProvider {
  readonly mode = 'mock' as const;
  private readonly base = new MockCalendarProvider();
  private nextId = 1;
  readonly calendars = new Map<string, Map<string, StoredEvent>>();
  private readonly deleted = new Set<string>();
  /** Runs before the operation takes effect; may wait or throw. */
  before: (op: Operation) => Promise<void> = () => Promise.resolve();
  /** Runs after it took effect (a lost response). */
  after: (op: Operation) => Promise<void> = () => Promise.resolve();

  reset(): void {
    this.calendars.clear();
    this.deleted.clear();
    this.before = () => Promise.resolve();
    this.after = () => Promise.resolve();
  }
  private calendar(id: string): Map<string, StoredEvent> {
    const existing = this.calendars.get(id) ?? new Map<string, StoredEvent>();
    this.calendars.set(id, existing);
    return existing;
  }
  eventsOf(bookingId: string): { calendarId: string; startAt: string }[] {
    return [...this.calendars].flatMap(([calendarId, events]) =>
      [...events.values()]
        .filter((e) => e.bookingId === bookingId)
        .map((e) => ({ calendarId, startAt: e.startAt })),
    );
  }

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
  listEvents(): Promise<CalendarEventLite[]> {
    return Promise.resolve([]);
  }
  async findEventByBookingId(_t: string, calendarId: string, id: string): Promise<string | null> {
    await this.before('find');
    return [...this.calendar(calendarId)].find(([, e]) => e.bookingId === id)?.[0] ?? null;
  }
  async createEvent(
    _t: string,
    calendarId: string,
    event: CalendarEventInput,
  ): Promise<{ eventId: string }> {
    await this.before('create');
    const eventId = `evt-${String(this.nextId++)}`;
    this.calendar(calendarId).set(eventId, stored(event));
    await this.after('create');
    return { eventId };
  }
  async updateEvent(
    _t: string,
    calendarId: string,
    eventId: string,
    event: CalendarEventInput,
  ): Promise<void> {
    await this.before('update');
    // Like Google: an update with `status: confirmed` revives a deleted event.
    if (!this.calendar(calendarId).has(eventId) && !this.deleted.has(`${calendarId}/${eventId}`)) {
      throw new CalendarProviderError('not_found', 'gone');
    }
    this.calendar(calendarId).set(eventId, stored(event));
    await this.after('update');
  }
  async deleteEvent(_t: string, calendarId: string, eventId: string): Promise<void> {
    await this.before('delete');
    if (!this.calendar(calendarId).delete(eventId)) {
      throw new CalendarProviderError('not_found', 'gone');
    }
    this.deleted.add(`${calendarId}/${eventId}`);
    await this.after('delete');
  }
}

function stored(event: CalendarEventInput): StoredEvent {
  return {
    bookingId: event.privateProps.stratosferaBookingId ?? '',
    startAt: event.startAt.toISOString(),
  };
}

const outage = () => new CalendarProviderError('http_error', 'scripted 503', { httpStatus: 503 });

/** Blocks the first matching call until `release`; later calls pass. */
function holdFirst(op: Operation) {
  let release: () => void = () => undefined;
  let reached: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const waiting = new Promise<void>((resolve) => (reached = resolve));
  let used = false;
  return {
    hook: async (current: Operation) => {
      if (current !== op || used) return;
      used = true;
      reached();
      await gate;
    },
    waiting,
    release: () => {
      release();
    },
  };
}

const google = new FakeGoogle();
const app = buildTestApp({ calendarProvider: google });
const fixtures = new TestFixtures();
const calendarService = createCalendarConnectionService({
  provider: google,
  cipher: TEST_TOKEN_CIPHER,
  logger,
  now,
});
let jobs: { payload: CalendarSyncJobPayload; ref: CalendarSyncJobRef }[] = [];
const calendarSync: CalendarSyncScheduler = {
  enqueue(payload, ref) {
    jobs.push({ payload, ref });
    return Promise.resolve();
  },
  close: () => Promise.resolve(),
};
const syncDeps = { calendarService, calendarProvider: google, calendarSync, logger, now };
const bookings = createBookingService({
  ...syncDeps,
  reminders: createRecordingReminderScheduler(),
});

let tenantId: string;
let userId: string;
let actor: BookingActor;
let serviceId: string;
let roomA: string;
let roomB: string;
let day = 2;

const at = (time: string) =>
  zonedDateTimeToUtc(addLocalDays(toLocalDate(now(), TZ), day), time, TZ);

async function connect(): Promise<void> {
  await calendarService.saveConnection(
    { tenantId, userId },
    {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: new Date(Date.now() + 3_600_000),
      scope: null,
    },
    [{ id: MAIN, summary: 'Main', primary: true }],
    'corr-connect',
  );
}

async function book(time = '10:00'): Promise<string> {
  const result = await bookings.create(
    tenantId,
    {
      serviceId,
      resourceId: roomA,
      startAt: at(time),
      customerName: 'Guest',
      idempotencyKey: randomUUID(),
    },
    actor,
    'corr-create',
  );
  return result.booking.id;
}

const move = (id: string, time: string, resourceId = roomA) =>
  bookings.reschedule(tenantId, id, { startAt: at(time), resourceId }, actor, 'corr-move');
const cancel = (id: string) => bookings.cancel(tenantId, id, actor, undefined, 'corr-cancel');

const read = (id: string) =>
  withTenantContext(tenantId, (tx) => tx.booking.findUniqueOrThrow({ where: { id } }));
const patch = (id: string, data: Parameters<typeof updateRow>[1]) => updateRow(id, data);
function updateRow(
  id: string,
  data: {
    calendarSyncStatus?: string;
    calendarSyncDueAt?: Date | null;
    calendarSyncSweeps?: number;
    externalCalendarId?: string | null;
  },
) {
  return withTenantContext(tenantId, (tx) => tx.booking.update({ where: { id }, data }));
}

/** Runs the recorded jobs like the worker would, until none is left. */
async function runJobs(): Promise<void> {
  for (let round = 0; jobs.length > 0; round += 1) {
    if (round > 5) throw new Error('calendar sync does not settle');
    for (const { payload } of jobs.splice(0)) await processCalendarSyncJob(payload, syncDeps);
  }
}

const sweep = (id: string, log = logger) =>
  processCalendarSyncSweep({
    calendarSync,
    logger: log,
    listDue: () => Promise.resolve([{ tenantId, bookingId: id }]),
  });

beforeAll(async () => {
  const owner = await fixtures.registerOwner(app, 'cal-sync');
  tenantId = owner.me.tenant.id;
  userId = owner.me.user.id;
  actor = { kind: 'HUMAN', userId };
  await owner.agent.patch('/api/v1/ai-config').send({ is24x7: true }).expect(200);
  const svc = await owner.agent
    .post('/api/v1/services')
    .send({ name: 'Massage', durationMinutes: 60, priceMinor: 5_000, currency: 'AMD' })
    .expect(201);
  serviceId = ServiceSchema.parse(svc.body).id;
  const room = async (name: string) =>
    BookingResourceSchema.parse(
      (await owner.agent.post('/api/v1/booking-resources').send({ name }).expect(201)).body,
    ).id;
  roomA = await room('Room A');
  roomB = await room('Room B');
  await withTenantContext(tenantId, (tx) =>
    tx.bookingResource.update({ where: { id: roomB }, data: { googleCalendarId: OTHER } }),
  );
});

afterAll(async () => {
  await fixtures.cleanup();
});

beforeEach(async () => {
  google.reset();
  jobs = [];
  day += 1;
  await connect();
});

describe('lost and failed syncs', () => {
  it('stores a future due date with every change, so the sweeper does not race it', async () => {
    const held = holdFirst('create');
    google.before = held.hook;
    const creating = book();
    await held.waiting;
    const row = await withTenantContext(tenantId, (tx) =>
      tx.booking.findFirstOrThrow({ where: { calendarSyncStatus: 'PENDING_SYNC' } }),
    );
    expect(row.calendarSyncDueAt?.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(await sweep(row.id)).toMatchObject({ enqueued: 0, abandoned: 0 });
    held.release();
    const id = await creating;
    expect(await read(id)).toMatchObject({
      calendarSyncStatus: 'SYNCED',
      calendarSyncDueAt: null,
      externalCalendarId: MAIN,
    });
  });

  it('repairs a booking whose process died after the commit (no job, no event)', async () => {
    google.before = () => Promise.reject(outage());
    const id = await book();
    jobs = []; // the job was lost with Redis or the process
    google.reset();
    await patch(id, { calendarSyncDueAt: null });
    expect(await sweep(id)).toMatchObject({ enqueued: 1 });
    expect(jobs[0]?.ref).toEqual({ version: 0, sweep: 1 });
    await runJobs();
    expect(google.eventsOf(id)).toHaveLength(1);
    // The count stays until the next change: a job id of this sweep still exists.
    expect(await read(id)).toMatchObject({ calendarSyncStatus: 'SYNCED', calendarSyncSweeps: 1 });
  });

  it('finds the event of an insert whose response was lost instead of adding a second one', async () => {
    google.after = () => Promise.reject(outage());
    const id = await book();
    google.after = () => Promise.resolve();
    expect(google.eventsOf(id)).toHaveLength(1);
    await runJobs();
    expect(google.eventsOf(id)).toHaveLength(1);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });

  it('retries a failed delete after a cancel until the event is gone', async () => {
    const id = await book();
    google.before = (op) => (op === 'delete' ? Promise.reject(outage()) : Promise.resolve());
    await cancel(id);
    expect(google.eventsOf(id)).toHaveLength(1);
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    expect(jobs.map((j) => j.ref)).toEqual([{ version: 1 }]);
    google.before = () => Promise.resolve();
    await runJobs();
    expect(google.eventsOf(id)).toHaveLength(0);
    expect(await read(id)).toMatchObject({
      calendarSyncStatus: 'NOT_CONNECTED',
      externalCalendarEventId: null,
      externalCalendarId: null,
    });
  });

  it('treats an event the owner already deleted as deleted', async () => {
    const id = await book();
    google.calendars.get(MAIN)?.clear();
    await cancel(id);
    expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
    expect(jobs).toHaveLength(0);
  });
});

describe('overlapping changes', () => {
  it('an older sync that finishes last does not leave the old time in Google', async () => {
    const id = await book('10:00');
    const held = holdFirst('update');
    google.before = held.hook;
    const slow = move(id, '12:00');
    await held.waiting;
    await move(id, '14:00');
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
    held.release();
    expect((await slow).calendarSynced).toBe(false);
    // The late write reached Google: exactly the drift that used to stay forever.
    expect(google.eventsOf(id)[0]?.startAt).toBe(at('12:00').toISOString());
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    // Raised once more, so that no other sync still in flight can settle.
    expect(jobs.map((j) => j.ref)).toEqual([{ version: 3 }]);
    await runJobs();
    expect(google.eventsOf(id)).toEqual([{ calendarId: MAIN, startAt: at('14:00').toISOString() }]);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });

  it('a newer sync that was overwritten before it settled does not count as synced', async () => {
    const id = await book('10:00');
    const slowWrite = holdFirst('update');
    google.before = slowWrite.hook;
    const older = move(id, '12:00');
    await slowWrite.waiting;
    // The newer write reaches Google, but its response is held back.
    const newerResponse = holdFirst('update');
    google.after = newerResponse.hook;
    const newer = move(id, '14:00');
    await newerResponse.waiting;
    slowWrite.release(); // now the older write lands on top and settles first
    await older;
    newerResponse.release();
    await newer;
    expect(google.eventsOf(id)[0]?.startAt).toBe(at('12:00').toISOString());
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    await runJobs();
    expect(google.eventsOf(id)).toEqual([{ calendarId: MAIN, startAt: at('14:00').toISOString() }]);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });

  it('a create that finishes after the cancel leaves no orphan event', async () => {
    const held = holdFirst('create');
    google.before = held.hook;
    const creating = book();
    await held.waiting;
    const { id } = await withTenantContext(tenantId, (tx) =>
      tx.booking.findFirstOrThrow({ where: { status: 'CONFIRMED', startAt: at('10:00') } }),
    );
    await cancel(id);
    // Nothing to delete yet, so the cancel already finished its own sync.
    expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
    held.release();
    await creating;
    expect(google.eventsOf(id)).toHaveLength(1);
    const row = await read(id);
    expect(row).toMatchObject({ calendarSyncStatus: 'PENDING_SYNC', externalCalendarId: MAIN });
    expect(row.externalCalendarEventId).not.toBeNull();
    expect(jobs.map((j) => j.ref)).toEqual([{ version: 2 }]);
    await runJobs();
    expect(google.eventsOf(id)).toHaveLength(0);
    expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
  });

  const findCreated = () =>
    withTenantContext(tenantId, (tx) =>
      tx.booking.findFirstOrThrow({ where: { status: 'CONFIRMED', startAt: at('10:00') } }),
    );

  it('a create whose response is lost after the cancel leaves no orphan event', async () => {
    const held = holdFirst('create');
    google.before = held.hook;
    google.after = (op) => (op === 'create' ? Promise.reject(outage()) : Promise.resolve());
    const creating = book();
    await held.waiting;
    const { id } = await findCreated();
    await cancel(id);
    expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
    held.release();
    await creating;
    expect(google.eventsOf(id)).toHaveLength(1);
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    expect(jobs.map((j) => j.ref)).toContainEqual({ version: 2 });
    await runJobs();
    expect(google.eventsOf(id)).toHaveLength(0);
    expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
  });

  it.each([
    { response: 'arrives', lost: false },
    { response: 'is lost', lost: true },
  ])(
    'a create that lands while the cancel is searching leaves no orphan: its response $response',
    async ({ lost }) => {
      google.after = (op) =>
        lost && op === 'create' ? Promise.reject(outage()) : Promise.resolve();
      const creates = holdFirst('create');
      const finds = holdFirst('find');
      google.before = async (op) => {
        if (op === 'create') await creates.hook(op);
      };
      // The cancel has already searched (and found nothing) when it is held here.
      const find = google.findEventByBookingId.bind(google);
      google.findEventByBookingId = async (token, calendarId, bookingId) => {
        const found = await find(token, calendarId, bookingId);
        await finds.hook('find');
        return found;
      };
      try {
        const creating = book();
        await creates.waiting;
        const { id } = await findCreated();
        const cancelling = cancel(id);
        await finds.waiting;
        creates.release();
        await creating;
        finds.release();
        await cancelling;
        expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
        await runJobs();
        expect(google.eventsOf(id)).toHaveLength(0);
        expect((await read(id)).calendarSyncStatus).toBe('NOT_CONNECTED');
      } finally {
        google.findEventByBookingId = find;
      }
    },
  );

  it('a move overtaken by the move back does not leave the booking without an event', async () => {
    const id = await book('10:00');
    const held = holdFirst('delete');
    google.before = async (op) => {
      await held.hook(op);
      if (op === 'create') throw outage();
    };
    const away = move(id, '11:00', roomB);
    await held.waiting;
    await move(id, '12:00', roomA); // patches the event the first move is about to delete
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
    held.release();
    await away;
    expect(google.eventsOf(id)).toHaveLength(0);
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    google.before = () => Promise.resolve();
    await runJobs();
    expect(google.eventsOf(id)).toEqual([{ calendarId: MAIN, startAt: at('12:00').toISOString() }]);
  });

  it('a late update does not leave a revived event in the calendar the booking moved out of', async () => {
    const id = await book('10:00');
    const update = holdFirst('update');
    const create = holdFirst('create');
    google.before = async (op) => {
      await update.hook(op);
      await create.hook(op);
    };
    const slow = move(id, '11:00');
    await update.waiting;
    const away = move(id, '13:00', roomB); // deletes the event, then waits in the insert
    await create.waiting;
    update.release(); // the late update revives the deleted event and settles first
    await slow;
    create.release();
    await away;
    await runJobs();
    expect(google.eventsOf(id)).toEqual([
      { calendarId: OTHER, startAt: at('13:00').toISOString() },
    ]);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });

  it('a sync that adopts a revived event just before its delete does not count as synced', async () => {
    const id = await book('10:00');
    const update = holdFirst('update');
    google.before = async (op) => {
      await update.hook(op);
      if (op === 'create') throw outage();
    };
    const slow = move(id, '11:00');
    await update.waiting;
    await move(id, '12:00', roomB); // deletes the event; the insert fails
    await move(id, '13:00', roomA); // back again; the insert fails, a retry is queued
    const remove = holdFirst('delete');
    google.before = remove.hook;
    update.release(); // revives the event, then wants to delete it
    await remove.waiting;
    await runJobs(); // the retry finds the revived event and settles on it
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
    remove.release();
    await slow;
    expect((await read(id)).calendarSyncStatus).toBe('PENDING_SYNC');
    await runJobs();
    expect(google.eventsOf(id)).toEqual([{ calendarId: MAIN, startAt: at('13:00').toISOString() }]);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });

  it('an insert with a lost response is found in its calendar after a move to another one', async () => {
    google.after = (op) => (op === 'create' ? Promise.reject(outage()) : Promise.resolve());
    const id = await book('10:00');
    google.after = () => Promise.resolve();
    await move(id, '11:00', roomB);
    await runJobs();
    expect(google.eventsOf(id)).toEqual([
      { calendarId: OTHER, startAt: at('11:00').toISOString() },
    ]);
  });

  it('two parallel creates end with one event', async () => {
    const held = holdFirst('create');
    google.before = held.hook;
    const creating = book('10:00');
    await held.waiting;
    const { id } = await withTenantContext(tenantId, (tx) =>
      tx.booking.findFirstOrThrow({ where: { status: 'CONFIRMED', startAt: at('10:00') } }),
    );
    await move(id, '15:00'); // no event yet: creates its own
    held.release();
    await creating;
    await runJobs();
    expect(google.eventsOf(id)).toEqual([{ calendarId: MAIN, startAt: at('15:00').toISOString() }]);
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });
});

describe('moves between calendars', () => {
  it('deletes in the old calendar and creates in the new one', async () => {
    const id = await book('10:00');
    await move(id, '11:00', roomB);
    expect(google.eventsOf(id)).toEqual([
      { calendarId: OTHER, startAt: at('11:00').toISOString() },
    ]);
    expect((await read(id)).externalCalendarId).toBe(OTHER);
  });

  it.each(['create', 'delete'] as const)('recovers when the %s fails halfway', async (failing) => {
    const id = await book('10:00');
    google.before = (op) => (op === failing ? Promise.reject(outage()) : Promise.resolve());
    await move(id, '11:00', roomB);
    const row = await read(id);
    expect(row.calendarSyncStatus).toBe('PENDING_SYNC');
    // Deleted → event id cleared, and the calendar is where the insert was tried;
    // not deleted → both still point at the old event.
    expect(row.externalCalendarId).toBe(failing === 'create' ? OTHER : MAIN);
    expect(row.externalCalendarEventId === null).toBe(failing === 'create');
    google.before = () => Promise.resolve();
    await runJobs();
    expect(google.eventsOf(id)).toEqual([
      { calendarId: OTHER, startAt: at('11:00').toISOString() },
    ]);
  });

  it('knows the old calendar of an event stored before the column existed', async () => {
    const id = await book('10:00');
    await patch(id, { externalCalendarId: null });
    google.before = (op) => (op === 'delete' ? Promise.reject(outage()) : Promise.resolve());
    await move(id, '11:00', roomB);
    expect((await read(id)).externalCalendarId).toBe(MAIN);
    google.before = () => Promise.resolve();
    await runJobs();
    expect(google.eventsOf(id)).toEqual([
      { calendarId: OTHER, startAt: at('11:00').toISOString() },
    ]);
  });
});

describe('sweeper', () => {
  it('backs off from 5 minutes to 6 hours, about 16 hours in total', () => {
    const minutes = Array.from({ length: CALENDAR_SYNC_MAX_SWEEPS }, (_, i) =>
      calendarSweepBackoffMinutes(i + 1),
    );
    expect(minutes).toEqual([5, 10, 20, 40, 80, 160, 320, 360]);
  });

  it('two sweepers at once enqueue a booking only once', async () => {
    const id = await book();
    await patch(id, { calendarSyncStatus: 'PENDING_SYNC', calendarSyncDueAt: null });
    const outcomes = await Promise.all([sweep(id), sweep(id)]);
    expect(outcomes.reduce((sum, o) => sum + o.enqueued, 0)).toBe(1);
    expect(jobs).toHaveLength(1);
    const due = (await read(id)).calendarSyncDueAt?.getTime() ?? 0;
    expect(due - Date.now()).toBeGreaterThan(4 * 60_000);
  });

  it('gives up with an alert; reconnecting tries again under fresh job ids', async () => {
    const id = await book();
    await patch(id, {
      calendarSyncStatus: 'PENDING_SYNC',
      calendarSyncDueAt: null,
      calendarSyncSweeps: CALENDAR_SYNC_MAX_SWEEPS,
    });
    const { logger: capturing, output } = createCapturingLogger();
    expect(await sweep(id, capturing)).toMatchObject({ abandoned: 1, enqueued: 0 });
    expect(output()).toContain(CALENDAR_SYNC_ABANDONED_ALERT);
    expect((await read(id)).calendarSyncStatus).toBe('FAILED');

    await resyncAfterReconnect({ calendarSync, logger, now }, tenantId, 'corr-reconnect');
    const job = jobs.find((j) => j.payload.bookingId === id);
    expect(job?.ref).toEqual({ version: 1 });
    expect(await read(id)).toMatchObject({
      calendarSyncStatus: 'PENDING_SYNC',
      calendarSyncSweeps: 0,
    });
    await runJobs();
    expect((await read(id)).calendarSyncStatus).toBe('SYNCED');
  });
});

describe('job ids in BullMQ', () => {
  it('a finished job of an older version or sweep never swallows the next one', async () => {
    const connection = new Redis(process.env.REDIS_URL ?? '', { maxRetriesPerRequest: null });
    const prefix = `test-cal-${randomUUID()}`;
    const queue = new Queue('calendar-sync', { connection, prefix });
    const scheduler = createCalendarSyncScheduler({ connection, prefix, logger });
    const bookingId = randomUUID();
    const payload = { tenantId, bookingId, correlationId: 'corr-ids' };
    try {
      await scheduler.enqueue(payload, { version: 1 });
      await scheduler.enqueue(payload, { version: 1 }); // the same state twice: one job
      await scheduler.enqueue(payload, { version: 2 });
      await scheduler.enqueue(payload, { version: 2, sweep: 1 });
      await scheduler.enqueue(payload, { version: 2, sweep: 2 });
      const all = await queue.getJobs();
      expect(all.map((j) => j.id).sort()).toEqual(
        [
          calendarSyncJobId(bookingId, { version: 1 }),
          calendarSyncJobId(bookingId, { version: 2 }),
          calendarSyncJobId(bookingId, { version: 2, sweep: 1 }),
          calendarSyncJobId(bookingId, { version: 2, sweep: 2 }),
        ].sort(),
      );
    } finally {
      await queue.obliterate({ force: true });
      await scheduler.close();
      await queue.close();
      await connection.quit();
    }
  });
});
