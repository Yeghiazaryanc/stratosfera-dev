import { randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  BookingResourceSchema,
  type BusinessHours,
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
import { createWaitlistService } from '../modules/bookings/waitlist.service';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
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
const calendarProvider = new MockCalendarProvider();
const calendarService = createCalendarConnectionService({
  provider: calendarProvider,
  cipher: TEST_TOKEN_CIPHER,
  logger,
  now,
});
const availabilityService = createAvailabilityService({ calendarService, logger, now });
const bookingService = createBookingService({
  calendarService,
  calendarProvider,
  reminders: createRecordingReminderScheduler(),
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
const at = (time: string) => zonedDateTimeToUtc(DATE, time, TZ).toISOString();

const Booked = z.object({
  ok: z.literal(true),
  data: z.object({ status: z.enum(['booked', 'rescheduled']), bookingId: z.uuid() }),
});
const Duplicate = z.object({
  ok: z.literal(false),
  code: z.literal('DUPLICATE_BOOKING'),
  existingBooking: z.object({
    id: z.uuid(),
    serviceName: z.string().nullable(),
    resourceName: z.string(),
    localDate: z.string(),
    localTime: z.string(),
    localEndDate: z.string(),
    localEndTime: z.string(),
  }),
});

let salon: Owner;
let haircutId: string;
let alice: { id: string; contactId: string };
let bob: { id: string; contactId: string };

async function sandboxConversation(owner: Owner) {
  const res = await owner.agent.post('/api/v1/sandbox/conversations').expect(201);
  const conv = SandboxConversationSchema.parse(res.body);
  const row = await withTenantContext(owner.me.tenant.id, (tx) =>
    tx.conversation.findUniqueOrThrow({ where: { id: conv.id }, select: { contactId: true } }),
  );
  return { id: conv.id, contactId: row.contactId };
}

/** A second, independent chat customer (WhatsApp contact + conversation). */
async function whatsappConversation(owner: Owner) {
  const tenantId = owner.me.tenant.id;
  return withTenantContext(tenantId, async (tx) => {
    const contact = await tx.contact.create({
      data: { tenantId, channelType: 'WHATSAPP', externalUserId: randomUUID() },
    });
    const conv = await tx.conversation.create({
      data: { tenantId, contactId: contact.id },
    });
    return { id: conv.id, contactId: contact.id };
  });
}

function toolsFor(conv: { id: string; contactId: string }) {
  return createBookingToolset({
    tenantId: salon.me.tenant.id,
    timezone: TZ,
    conversationId: conv.id,
    messageId: randomUUID(),
    contactId: conv.contactId,
    correlationId: 'corr-duplicate',
    bookingService,
    availabilityService,
    waitlistService,
  });
}

function book(conv: { id: string; contactId: string }, time: string, name: string) {
  return toolsFor(conv).execute('book_appointment', {
    serviceId: haircutId,
    startAt: at(time),
    customerName: name,
  });
}

async function activeBookingsOf(contactId: string): Promise<number> {
  const tenantId = salon.me.tenant.id;
  return withTenantContext(tenantId, (tx) =>
    tx.booking.count({
      where: { tenantId, contactId, status: { in: ['PENDING', 'CONFIRMED'] } },
    }),
  );
}

beforeAll(async () => {
  salon = await fixtures.registerOwner(app, 'dup-guard');
  await salon.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
  const service = await salon.agent
    .post('/api/v1/services')
    .send({ name: 'Haircut', durationMinutes: 60, priceMinor: 10_000, currency: 'AMD' })
    .expect(201);
  haircutId = ServiceSchema.parse(service.body).id;
  // Multi-resource tenant: the default resource + a second specialist.
  BookingResourceSchema.parse(
    (
      await salon.agent
        .post('/api/v1/booking-resources')
        .send({ name: 'Chair 2', kind: 'SPECIALIST' })
        .expect(201)
    ).body,
  );
  alice = await sandboxConversation(salon);
  bob = await whatsappConversation(salon);
  expect(alice.contactId).not.toBe(bob.contactId);
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('AI duplicate booking guard (same contact, multi-resource tenant)', () => {
  let firstId: string;
  let adjacentId: string;

  it('books the first slot normally', async () => {
    firstId = Booked.parse(await book(alice, '10:00', 'Alice')).data.bookingId;
    expect(await activeBookingsOf(alice.contactId)).toBe(1);
  });

  it('rejects an overlapping AI booking for the same contact with the existing details', async () => {
    const result = Duplicate.parse(await book(alice, '10:30', 'Alice'));
    expect(result.existingBooking).toMatchObject({
      id: firstId,
      serviceName: 'Haircut',
      localDate: DATE,
      localTime: '10:00',
      localEndDate: DATE,
      localEndTime: '11:00',
    });
    // Free second resource existed, yet no duplicate was created.
    expect(await activeBookingsOf(alice.contactId)).toBe(1);
  });

  it('lets a different contact book the same slot on the second resource', async () => {
    Booked.parse(await book(bob, '10:00', 'Bob'));
    expect(await activeBookingsOf(bob.contactId)).toBe(1);
  });

  it('does NOT treat a back-to-back adjacent slot (11:00–12:00 after 10:00–11:00) as a duplicate', async () => {
    adjacentId = Booked.parse(await book(alice, '11:00', 'Alice')).data.bookingId;
    expect(await activeBookingsOf(alice.contactId)).toBe(2);
  });

  it('allows a non-overlapping later time for the same contact', async () => {
    Booked.parse(await book(alice, '15:00', 'Alice'));
    expect(await activeBookingsOf(alice.contactId)).toBe(3);
  });

  it('rejects an AI reschedule onto another own booking, but not onto its own old time', async () => {
    const tools = toolsFor(alice);
    const clash = Duplicate.parse(
      await tools.execute('reschedule_appointment', {
        bookingId: adjacentId,
        newStartAt: at('10:30'),
      }),
    );
    expect(clash.existingBooking.id).toBe(firstId);

    // 11:30 overlaps only the booking being moved (excluded) → allowed.
    Booked.parse(
      await tools.execute('reschedule_appointment', {
        bookingId: adjacentId,
        newStartAt: at('11:30'),
      }),
    );
  });

  it('leaves HUMAN (dashboard) bookings unaffected for the same customer', async () => {
    const actor = { kind: 'HUMAN', userId: salon.me.user.id } as const;
    const input = {
      serviceId: haircutId,
      startAt: new Date(at('16:00')),
      customerName: 'Walk-in Carol',
      customerPhone: '+37491000111',
    };
    const first = await bookingService.create(
      salon.me.tenant.id,
      { ...input, idempotencyKey: randomUUID() },
      actor,
      'corr-human-1',
    );
    const second = await bookingService.create(
      salon.me.tenant.id,
      { ...input, idempotencyKey: randomUUID() },
      actor,
      'corr-human-2',
    );
    expect(first.created && second.created).toBe(true);
    expect(second.booking.contactId).toBe(first.booking.contactId);
    expect(second.booking.resourceId).not.toBe(first.booking.resourceId);
  });
});
