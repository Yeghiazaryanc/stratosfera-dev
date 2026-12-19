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
    date: DATE,
    time: time,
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
        newDate: DATE,
        newTime: '10:30',
      }),
    );
    expect(clash.existingBooking.id).toBe(firstId);

    // 11:30 overlaps only the booking being moved (excluded) → allowed.
    Booked.parse(
      await tools.execute('reschedule_appointment', {
        bookingId: adjacentId,
        newDate: DATE,
        newTime: '11:30',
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

describe('AI booking for someone else (requester contact integrity)', () => {
  const ARMEN = { name: 'Արմեն Թեստ', phone: '+37491000001' };
  const DAVIT = { name: 'Դավիթ', phone: '+37491000002' };
  let carol: { id: string; contactId: string };
  let ownId: string;

  const Unavailable = z.object({ ok: z.literal(false), code: z.literal('SLOT_UNAVAILABLE') });

  function bookFriend(time: string, friend: { name: string; phone?: string }) {
    return toolsFor(carol).execute('book_appointment', {
      serviceId: haircutId,
      date: DATE,
      time: time,
      customerName: ARMEN.name,
      customerPhone: ARMEN.phone,
      forSomeoneElse: true,
      attendeeName: friend.name,
      ...(friend.phone !== undefined && { attendeePhone: friend.phone }),
    });
  }

  async function contactOf(contactId: string) {
    return withTenantContext(salon.me.tenant.id, (tx) =>
      tx.contact.findUniqueOrThrow({
        where: { id: contactId },
        select: { displayName: true, phone: true },
      }),
    );
  }

  async function bookingRow(id: string) {
    return withTenantContext(salon.me.tenant.id, (tx) =>
      tx.booking.findUniqueOrThrow({
        where: { id },
        select: {
          contactId: true,
          notes: true,
          resourceId: true,
          contact: { select: { displayName: true, phone: true } },
        },
      }),
    );
  }

  beforeAll(async () => {
    carol = await whatsappConversation(salon);
  });

  it('(a) a friend booking after the requester own booking preserves the requester contact', async () => {
    ownId = Booked.parse(
      await toolsFor(carol).execute('book_appointment', {
        serviceId: haircutId,
        date: DATE,
        time: '13:00',
        customerName: ARMEN.name,
        customerPhone: ARMEN.phone,
      }),
    ).data.bookingId;
    expect(await contactOf(carol.contactId)).toEqual({
      displayName: ARMEN.name,
      phone: ARMEN.phone,
    });

    const friendId = Booked.parse(await bookFriend('14:00', DAVIT)).data.bookingId;

    expect(await contactOf(carol.contactId)).toEqual({
      displayName: ARMEN.name,
      phone: ARMEN.phone,
    });
    // The earlier booking still shows the requester, not the friend.
    expect((await bookingRow(ownId)).contact).toEqual({
      displayName: ARMEN.name,
      phone: ARMEN.phone,
    });
    // (b) the tag is written by the backend, deterministically.
    const friend = await bookingRow(friendId);
    expect(friend.contactId).toBe(carol.contactId);
    expect(friend.notes).toBe('[Friend / Referral: Դավիթ (+37491000002)]');
  });

  it('(c) a same-contact duplicate self-booking still returns DUPLICATE_BOOKING', async () => {
    const before = await activeBookingsOf(carol.contactId);
    const result = Duplicate.parse(
      await toolsFor(carol).execute('book_appointment', {
        serviceId: haircutId,
        date: DATE,
        time: '13:30',
        customerName: ARMEN.name,
        customerPhone: ARMEN.phone,
      }),
    );
    expect(result.existingBooking).toMatchObject({
      id: ownId,
      localTime: '13:00',
      localEndTime: '14:00',
    });
    expect(await activeBookingsOf(carol.contactId)).toBe(before);
  });

  it('(d) a friend booking at the same time succeeds on a second free resource, then SLOT_UNAVAILABLE', async () => {
    const sideBySide = Booked.parse(await bookFriend('13:00', { name: 'Մարիամ' })).data.bookingId;
    const row = await bookingRow(sideBySide);
    expect(row.resourceId).not.toBe((await bookingRow(ownId)).resourceId);
    expect(row.notes).toBe('[Friend / Referral: Մարիամ]');
    // Both chairs are now taken at 13:00: slot conflicts still apply.
    Unavailable.parse(await bookFriend('13:00', { name: 'Գոռ', phone: '+37491000003' }));
    expect(await contactOf(carol.contactId)).toEqual({
      displayName: ARMEN.name,
      phone: ARMEN.phone,
    });
  });

  it('(b) an inferred friend booking (friend details in customer fields) leaves the contact alone and tags notes', async () => {
    const id = Booked.parse(
      await toolsFor(carol).execute('book_appointment', {
        serviceId: haircutId,
        date: DATE,
        time: '17:00',
        customerName: DAVIT.name,
        customerPhone: DAVIT.phone,
        customerEmail: 'davit@example.com',
        notes: '[Friend / Referral: David] first visit',
      }),
    ).data.bookingId;
    expect(await contactOf(carol.contactId)).toEqual({
      displayName: ARMEN.name,
      phone: ARMEN.phone,
    });
    const email = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.contact.findUniqueOrThrow({ where: { id: carol.contactId }, select: { email: true } }),
    );
    expect(email.email).toBeNull();
    expect((await bookingRow(id)).notes).toBe(
      '[Friend / Referral: Դավիթ (+37491000002)]\nfirst visit',
    );
  });

  it('rejects forSomeoneElse without attendeeName', async () => {
    const result = await toolsFor(carol).execute('book_appointment', {
      serviceId: haircutId,
      date: DATE,
      time: '12:00',
      customerName: ARMEN.name,
      forSomeoneElse: true,
    });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });
});
