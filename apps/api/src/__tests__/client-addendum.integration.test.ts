import { createHmac, randomUUID } from 'node:crypto';
import { withTenantContext } from '@stratosfera/db';
import {
  AUTO_SERVICE_QUALIFICATION_RULE,
  AiConfigResponseSchema,
  AvailabilityResponseSchema,
  BookingSchema,
  type BusinessHours,
  ErrorResponseSchema,
  OutboundWebhookJobPayloadSchema,
  SandboxConversationSchema,
  ServiceSchema,
  WaitlistEntrySchema,
  WaitlistPageSchema,
  WebhookTestResponseSchema,
  addLocalDays,
  getSubTemplate,
  templateKbTitle,
  toLocalDate,
  toLocalTime,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { UnrecoverableError } from 'bullmq';
import type request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createLogger } from '../lib/logger';
import { createAvailabilityService } from '../modules/bookings/availability.service';
import { createBookingToolset } from '../modules/bookings/booking-tools';
import { createBookingService } from '../modules/bookings/booking.service';
import { createReminderDispatcher, processReminderJob } from '../modules/bookings/reminder-worker';
import { createWaitlistService } from '../modules/bookings/waitlist.service';
import { createCalendarConnectionService } from '../modules/calendar/calendar-connection.service';
import { MockCalendarProvider } from '../modules/calendar/mock-provider';
import { MockEmailProvider } from '../modules/notifications/email-provider';
import { buildBookingWebhookBody } from '../modules/webhooks/outbound-webhook-queue';
import { processOutboundWebhookJob } from '../modules/webhooks/outbound-webhook-worker';
import {
  TEST_TOKEN_CIPHER,
  TestFixtures,
  buildTestApp,
  createFakeWebhookDeliverer,
  createRecordingEngagementScheduler,
  createRecordingReminderScheduler,
  createRecordingWebhookScheduler,
} from './helpers/test-app';

const TZ = 'Asia/Yerevan';
const SECRET = 'whsec_addendum_0123456789';
const DEPOSIT_URL = 'https://pay.example.com/deposit/aura';
const WEBHOOK_URL = 'https://hooks.example.com/stratosfera';

const logger = createLogger({ level: 'silent' });
const mail = new MockEmailProvider();
const webhooks = createRecordingWebhookScheduler();
const testDeliverer = createFakeWebhookDeliverer();
const app = buildTestApp({
  emailProvider: mail,
  outboundWebhookScheduler: webhooks,
  webhookDeliverer: testDeliverer.deliver,
});
const fixtures = new TestFixtures();

// Services wired exactly like the app, for driving the AI tools directly.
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
  outboundWebhooks: webhooks,
  logger,
  now,
});
const waitlistService = createWaitlistService({
  emailProvider: mail,
  webOrigin: 'http://localhost:3000',
  logger,
});

type Owner = Awaited<ReturnType<TestFixtures['registerOwner']>>;
type Agent = Owner['agent'];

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

const today = toLocalDate(new Date(), TZ);
const day = (n: number) => addLocalDays(today, n);
const at = (date: string, time: string) => zonedDateTimeToUtc(date, time, TZ).toISOString();

const ToolOk = z.object({ ok: z.literal(true), data: z.record(z.string(), z.unknown()) });
// Local-only: the model never receives a UTC `startAt` it could mis-convert.
const SlotView = z.strictObject({
  localDate: z.string(),
  localTime: z.string(),
  localEndTime: z.string(),
  resources: z.array(z.object({ id: z.string(), name: z.string() })),
});
const CheckData = z.object({
  totalAvailableCount: z.number(),
  matchingCount: z.number(),
  suggestedSlots: z.array(SlotView),
  moreAvailable: z.boolean(),
  alternativeDays: z
    .array(z.object({ date: z.string(), totalAvailableCount: z.number() }).strict())
    .optional(),
  nextAvailableSlots: z.array(SlotView).optional(),
  waitlistAvailable: z.boolean().optional(),
});
/** Every slot object anywhere in a check_availability payload. */
function slotCount(data: z.infer<typeof CheckData>): number {
  return data.suggestedSlots.length + (data.nextAvailableSlots?.length ?? 0);
}
const BookedData = z.object({
  status: z.literal('booked'),
  bookingId: z.uuid(),
  depositPaymentUrl: z.string().nullable(),
});
const WaitlistedData = z.object({
  status: z.enum(['waitlisted', 'already_waitlisted']),
  waitlistEntryId: z.uuid(),
});

async function createService(agent: Agent, name: string, durationMinutes: number) {
  const res = await agent
    .post('/api/v1/services')
    .send({ name, durationMinutes, priceMinor: 10_000, currency: 'AMD' })
    .expect(201);
  return ServiceSchema.parse(res.body);
}

async function sandboxConversation(owner: Owner) {
  const res = await owner.agent.post('/api/v1/sandbox/conversations').expect(201);
  const conv = SandboxConversationSchema.parse(res.body);
  const row = await withTenantContext(owner.me.tenant.id, (tx) =>
    tx.conversation.findUniqueOrThrow({ where: { id: conv.id }, select: { contactId: true } }),
  );
  return { id: conv.id, contactId: row.contactId };
}

/** A fresh chat customer (own WhatsApp contact, no name / phone / email yet). */
async function freshChatConversation(owner: Owner) {
  const tenantId = owner.me.tenant.id;
  return withTenantContext(tenantId, async (tx) => {
    const contact = await tx.contact.create({
      data: { tenantId, channelType: 'WHATSAPP', externalUserId: randomUUID() },
    });
    const conv = await tx.conversation.create({ data: { tenantId, contactId: contact.id } });
    return { id: conv.id, contactId: contact.id };
  });
}

function toolsFor(tenantId: string, conv: { id: string; contactId: string }) {
  return createBookingToolset({
    tenantId,
    timezone: TZ,
    conversationId: conv.id,
    messageId: randomUUID(),
    contactId: conv.contactId,
    correlationId: 'corr-addendum',
    bookingService,
    availabilityService,
    waitlistService,
  });
}

function errorCode(res: request.Response): string {
  return ErrorResponseSchema.parse(res.body).error.code;
}

async function auditRows(tenantId: string, action: string) {
  return withTenantContext(tenantId, (tx) =>
    tx.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } }),
  );
}

let salon: Owner;
let other: Owner;
let haircutId: string;
let fullDayId: string;

beforeAll(async () => {
  salon = await fixtures.registerOwner(app, 'addendum');
  other = await fixtures.registerOwner(app, 'addendum-other');
  await salon.agent
    .patch('/api/v1/ai-config')
    .send({
      businessHours: ALL_WEEK,
      depositPaymentUrl: DEPOSIT_URL,
      bookingWebhookUrl: WEBHOOK_URL,
      bookingWebhookSecret: SECRET,
    })
    .expect(200);
  haircutId = (await createService(salon.agent, 'Haircut', 60)).id;
  // 9 h fills the 09:00–18:00 day of the single default resource.
  fullDayId = (await createService(salon.agent, 'Full detailing', 540)).id;
});

afterAll(async () => {
  await fixtures.cleanup();
});

describe('AI config: outbound webhook (SSRF + encrypted secret)', () => {
  it.each([
    'http://127.0.0.1/hook',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost:8080/hook',
    'http://10.0.0.7/hook',
    'https://hooks.example.com:6379/x',
  ])('rejects %s with a field error', async (url) => {
    const res = await salon.agent.patch('/api/v1/ai-config').send({ bookingWebhookUrl: url });
    expect([400, 422]).toContain(res.status);
    const body = ErrorResponseSchema.parse(res.body);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.fieldErrors?.bookingWebhookUrl).toBeDefined();
  });

  it('stores the signing secret encrypted and never returns it', async () => {
    const res = await salon.agent.get('/api/v1/ai-config').expect(200);
    const { config } = AiConfigResponseSchema.parse(res.body);
    expect(config).toMatchObject({
      bookingWebhookUrl: WEBHOOK_URL,
      hasBookingWebhookSecret: true,
      depositPaymentUrl: DEPOSIT_URL,
      is24x7: false,
    });
    expect(JSON.stringify(res.body)).not.toContain(SECRET);

    const row = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.aiConfig.findUniqueOrThrow({ where: { tenantId: salon.me.tenant.id } }),
    );
    expect(row.bookingWebhookSecretEnc).toMatch(/^v1:/);
    expect(row.bookingWebhookSecretEnc).not.toContain(SECRET);
    expect(TEST_TOKEN_CIPHER.decrypt(row.bookingWebhookSecretEnc ?? '')).toBe(SECRET);

    const audits = await auditRows(salon.me.tenant.id, 'ai_config.updated');
    expect(JSON.stringify(audits)).not.toContain(SECRET);
    expect(JSON.stringify(audits)).toContain('bookingWebhookSecret');
  });

  it('can clear and re-set the secret', async () => {
    const cleared = await salon.agent
      .patch('/api/v1/ai-config')
      .send({ bookingWebhookSecret: null })
      .expect(200);
    expect(AiConfigResponseSchema.parse(cleared.body).config.hasBookingWebhookSecret).toBe(false);
    const short = await salon.agent.patch('/api/v1/ai-config').send({ bookingWebhookSecret: 'x' });
    expect(short.status).toBe(400);
    await salon.agent.patch('/api/v1/ai-config').send({ bookingWebhookSecret: SECRET }).expect(200);
  });

  it('sends a signed test webhook synchronously (managers only)', async () => {
    const agent = await fixtures.addMemberAndLogin(app, salon.me.tenant.id, 'AGENT', 'wh-agent');
    expect((await agent.agent.post('/api/v1/ai-config/webhook-test')).status).toBe(403);

    const before = testDeliverer.requests.length;
    const res = await salon.agent.post('/api/v1/ai-config/webhook-test').expect(200);
    const result = WebhookTestResponseSchema.parse(res.body);
    expect(result).toMatchObject({ ok: true, statusCode: 200, errorCode: null });

    const sent = testDeliverer.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(WEBHOOK_URL);
    expect(sent[0]?.headers['x-stratosfera-event']).toBe('webhook.test');
    expect(sent[0]?.headers['x-stratosfera-delivery-id']).toBe(result.deliveryId);
    const raw = sent[0]?.body ?? '';
    expect(sent[0]?.headers['x-stratosfera-signature']).toBe(
      `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`,
    );
  });

  it('rate-limits webhook tests per tenant', async () => {
    const limited = buildTestApp({
      emailProvider: mail,
      webhookDeliverer: createFakeWebhookDeliverer().deliver,
      rateLimits: { webhookTest: { limit: 1, windowSec: 60 } },
    });
    const owner = await fixtures.registerOwner(limited, 'wh-limit');
    await owner.agent
      .patch('/api/v1/ai-config')
      .send({ bookingWebhookUrl: WEBHOOK_URL })
      .expect(200);
    await owner.agent.post('/api/v1/ai-config/webhook-test').expect(200);
    const second = await owner.agent.post('/api/v1/ai-config/webhook-test');
    expect(second.status).toBe(429);
    expect(second.headers['retry-after']).toBeDefined();
  });

  it('reports a test without a configured URL as a validation error', async () => {
    const res = await other.agent.post('/api/v1/ai-config/webhook-test');
    expect(res.status).toBe(400);
    expect(errorCode(res)).toBe('VALIDATION_ERROR');
  });
});

describe('Auto Service & Detailing template', () => {
  it('applies services, KB, the 4-question prompt, HOURLY mode and Vision (legacy slug)', async () => {
    const owner = await fixtures.registerOwner(app, 'auto-service');
    const auto = getSubTemplate('auto_repair_service');
    await owner.agent
      .post('/api/v1/templates/auto-service-detailing/apply')
      .send({ mode: 'replace', locale: 'en' })
      .expect(200);

    const { config } = AiConfigResponseSchema.parse(
      (await owner.agent.get('/api/v1/ai-config').expect(200)).body,
    );
    expect(config.visionEnabled).toBe(true);
    expect(config.bookingMode).toBe('HOURLY');
    expect(config.personaName).toBe(auto.locales.en.personaName);
    expect(config.appliedTemplateKey).toBe('auto_repair_service');
    expect(config.systemPromptOverride).toContain(AUTO_SERVICE_QUALIFICATION_RULE);

    const tenantId = owner.me.tenant.id;
    const { services, kb } = await withTenantContext(tenantId, async (tx) => ({
      services: await tx.service.findMany({ where: { tenantId, isActive: true } }),
      kb: await tx.knowledgeSource.findFirst({
        where: { tenantId, title: templateKbTitle(auto, 'en') },
        include: { _count: { select: { chunks: true } } },
      }),
    }));
    expect(services.map((s) => s.name).sort()).toEqual(
      auto.locales.en.services.map((s) => s.name).sort(),
    );
    expect(kb?.status).toBe('READY');
    expect(kb?._count.chunks).toBeGreaterThan(0);
  });
});

describe('Flexible contact, email reminders and deposit link', () => {
  let emailBookingId: string;
  let nameOnlyBookingId: string;

  it('books staff appointments with email only and with a name only', async () => {
    const emailRes = await salon.agent
      .post('/api/v1/bookings')
      .send({
        serviceId: haircutId,
        startAt: at(day(1), '10:00'),
        customerName: 'Email Only',
        customerEmail: '  Email.Only@Example.com ',
      })
      .expect(201);
    const emailBooking = BookingSchema.parse(emailRes.body);
    expect(emailBooking).toMatchObject({
      customerEmail: 'email.only@example.com',
      customerPhone: null,
    });
    emailBookingId = emailBooking.id;

    const nameRes = await salon.agent
      .post('/api/v1/bookings')
      .send({ serviceId: haircutId, startAt: at(day(1), '11:00'), customerName: 'Name Only' })
      .expect(201);
    const nameBooking = BookingSchema.parse(nameRes.body);
    expect(nameBooking).toMatchObject({ customerEmail: null, customerPhone: null });
    nameOnlyBookingId = nameBooking.id;

    const contacts = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.contact.findMany({
        where: { id: { in: [emailBooking.contactId, nameBooking.contactId] } },
        select: { id: true, externalUserId: true, email: true },
      }),
    );
    const byId = new Map(contacts.map((c) => [c.id, c]));
    expect(byId.get(emailBooking.contactId)).toMatchObject({
      externalUserId: 'email:email.only@example.com',
      email: 'email.only@example.com',
    });
    expect(byId.get(nameBooking.contactId)?.externalUserId).toMatch(/^manual:/);

    const bad = await salon.agent.post('/api/v1/bookings').send({
      serviceId: haircutId,
      startAt: at(day(1), '12:00'),
      customerName: 'Bad Email',
      customerEmail: 'not-an-email',
    });
    expect(bad.status).toBe(400);
  });

  it('delivers the localized reminder by email, and logs it for name-only contacts', async () => {
    const dispatcher = createReminderDispatcher({ logger, emailProvider: mail });
    const before = mail.deliveries.length;
    const startAt = at(day(1), '10:00');
    const outcome = await processReminderJob(
      {
        tenantId: salon.me.tenant.id,
        bookingId: emailBookingId,
        kind: '24h',
        startAt,
        correlationId: 'corr-reminder',
      },
      { dispatcher },
    );
    expect(outcome).toEqual({ status: 'sent' });
    const sent = mail.deliveries.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('email.only@example.com');
    expect(sent[0]?.subject).toContain(salon.me.tenant.name);
    expect(sent[0]?.text).toContain(`${day(1)} ${toLocalTime(new Date(startAt), TZ)}`);

    await processReminderJob(
      {
        tenantId: salon.me.tenant.id,
        bookingId: nameOnlyBookingId,
        kind: '2h',
        startAt: at(day(1), '11:00'),
        correlationId: 'corr-reminder-2',
      },
      { dispatcher },
    );
    expect(mail.deliveries).toHaveLength(before + 1);
    const audits = await auditRows(salon.me.tenant.id, 'booking.reminder.sent');
    const deliveries = audits.map(
      (a) => z.object({ delivery: z.string() }).parse(a.metadata).delivery,
    );
    expect(deliveries).toEqual(expect.arrayContaining(['email', 'log']));
  });

  it('returns the deposit link from book_appointment and stores the chat contact email', async () => {
    const conv = await sandboxConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const result = ToolOk.parse(
      await tools.execute('book_appointment', {
        serviceId: haircutId,
        date: day(1),
        time: '13:00',
        customerName: 'Lilit',
        customerEmail: 'Lilit@Example.com',
      }),
    );
    const data = BookedData.parse(result.data);
    expect(data.depositPaymentUrl).toBe(DEPOSIT_URL);
    expect(tools.lastAction()?.action).toBe('booked');
    const contact = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.contact.findUniqueOrThrow({ where: { id: conv.contactId } }),
    );
    expect(contact).toMatchObject({ displayName: 'Lilit', email: 'lilit@example.com' });
  });
});

describe('Outbound booking webhooks', () => {
  it('enqueues booking.created / booking.cancelled with a clean booking snapshot', async () => {
    const res = await salon.agent
      .post('/api/v1/bookings')
      .send({
        serviceId: haircutId,
        startAt: at(day(1), '15:00'),
        customerName: 'Hook Customer',
        customerPhone: '+374 91 123456',
      })
      .expect(201);
    const booking = BookingSchema.parse(res.body);
    const created = webhooks.enqueued.find(
      (e) => e.booking.id === booking.id && e.event === 'booking.created',
    );
    expect(created).toMatchObject({ tenantId: salon.me.tenant.id });
    expect(created?.booking.customerPhone).toBe('+37491123456');

    await salon.agent.patch(`/api/v1/bookings/${booking.id}/cancel`).send({}).expect(200);
    const cancelled = webhooks.enqueued.find(
      (e) => e.booking.id === booking.id && e.event === 'booking.cancelled',
    );
    expect(cancelled?.booking.status).toBe('CANCELLED');
  });

  it('does not enqueue for tenants without a webhook URL', async () => {
    const service = await createService(other.agent, 'Massage', 60);
    await other.agent.patch('/api/v1/ai-config').send({ businessHours: ALL_WEEK }).expect(200);
    const res = await other.agent
      .post('/api/v1/bookings')
      .send({ serviceId: service.id, startAt: at(day(1), '10:00'), customerName: 'No Hook' })
      .expect(201);
    const booking = BookingSchema.parse(res.body);
    expect(webhooks.enqueued.some((e) => e.booking.id === booking.id)).toBe(false);
  });

  it('worker delivers with a valid HMAC signature and audits without PII', async () => {
    const event = webhooks.enqueued.find((e) => e.event === 'booking.created');
    if (event === undefined) throw new Error('expected an enqueued booking.created event');
    const payload = OutboundWebhookJobPayloadSchema.parse({
      tenantId: event.tenantId,
      deliveryId: event.deliveryId,
      event: event.event,
      bookingId: event.booking.id,
      payload: buildBookingWebhookBody(event.event, event.deliveryId, new Date(), event.booking),
      correlationId: 'corr-webhook',
    });
    const fake = createFakeWebhookDeliverer();
    const outcome = await processOutboundWebhookJob(payload, {
      deliver: fake.deliver,
      cipher: TEST_TOKEN_CIPHER,
      logger,
      attempt: 1,
      maxAttempts: 5,
    });
    expect(outcome).toEqual({ status: 'delivered', statusCode: 200 });
    const sent = fake.requests[0];
    const raw = sent?.body ?? '';
    expect(JSON.parse(raw)).toEqual(payload.payload);
    expect(sent?.headers['x-stratosfera-signature']).toBe(
      `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`,
    );

    const audits = await auditRows(salon.me.tenant.id, 'webhook.delivered');
    const audit = audits.find(
      (a) => z.object({ deliveryId: z.string() }).parse(a.metadata).deliveryId === event.deliveryId,
    );
    expect(audit).toBeDefined();
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain(WEBHOOK_URL);
    if (event.booking.customerName !== null) {
      expect(serialized).not.toContain(event.booking.customerName);
    }
  });

  it('retries 5xx (auditing only the final failure) and gives up on 4xx', async () => {
    const event = webhooks.enqueued[0];
    if (event === undefined) throw new Error('expected an enqueued event');
    const payload = OutboundWebhookJobPayloadSchema.parse({
      tenantId: event.tenantId,
      deliveryId: randomUUID(),
      event: event.event,
      bookingId: event.booking.id,
      payload: buildBookingWebhookBody(event.event, randomUUID(), new Date(), event.booking),
      correlationId: 'corr-webhook-fail',
    });
    const failing = createFakeWebhookDeliverer({ status: 503 });
    const deps = { deliver: failing.deliver, cipher: TEST_TOKEN_CIPHER, logger, maxAttempts: 5 };
    const failedBefore = (await auditRows(salon.me.tenant.id, 'webhook.failed')).length;

    await expect(processOutboundWebhookJob(payload, { ...deps, attempt: 1 })).rejects.toMatchObject(
      {
        code: 'HTTP_ERROR',
      },
    );
    expect(await auditRows(salon.me.tenant.id, 'webhook.failed')).toHaveLength(failedBefore);
    await expect(processOutboundWebhookJob(payload, { ...deps, attempt: 5 })).rejects.toMatchObject(
      {
        code: 'HTTP_ERROR',
      },
    );
    expect(await auditRows(salon.me.tenant.id, 'webhook.failed')).toHaveLength(failedBefore + 1);

    const rejected = createFakeWebhookDeliverer({ status: 410 });
    await expect(
      processOutboundWebhookJob(payload, { ...deps, deliver: rejected.deliver, attempt: 1 }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});

describe('check_availability: nearest open days', () => {
  it('returns alternative day summaries and at most 2 next slots when the day is fully booked', async () => {
    await salon.agent
      .post('/api/v1/bookings')
      .send({ serviceId: fullDayId, startAt: at(day(2), '09:00'), customerName: 'Full Day' })
      .expect(201);
    const conv = await sandboxConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const result = ToolOk.parse(
      await tools.execute('check_availability', { serviceId: fullDayId, date: day(2) }),
    );
    const data = CheckData.parse(result.data);
    expect(data.totalAvailableCount).toBe(0);
    expect(data.suggestedSlots).toEqual([]);
    expect(data.waitlistAvailable).toBe(true);
    expect(data.alternativeDays?.map((d) => d.date)).toEqual([day(3), day(4), day(5)]);
    expect(data.nextAvailableSlots?.map((s) => [s.localDate, s.localTime])).toEqual([
      [day(3), '09:00'],
      [day(4), '09:00'],
    ]);
    expect(slotCount(data)).toBeLessThanOrEqual(2);
  });

  it('does not scan when the requested day has free slots', async () => {
    const conv = await sandboxConversation(salon);
    const result = ToolOk.parse(
      await toolsFor(salon.me.tenant.id, conv).execute('check_availability', {
        serviceId: haircutId,
        date: day(3),
      }),
    );
    const data = CheckData.parse(result.data);
    expect(data.totalAvailableCount).toBeGreaterThan(0);
    expect(data.alternativeDays).toBeUndefined();
    expect(data.nextAvailableSlots).toBeUndefined();
  });

  it('never hands the model more than 2 slots, even on a wide-open day', async () => {
    const conv = await sandboxConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const data = CheckData.parse(
      ToolOk.parse(
        await tools.execute('check_availability', { serviceId: haircutId, date: day(4) }),
      ).data,
    );
    expect(data.totalAvailableCount).toBeGreaterThan(12);
    expect(data.matchingCount).toBe(data.totalAvailableCount);
    expect(data.suggestedSlots).toHaveLength(2);
    expect(data.moreAvailable).toBe(true);
    expect(slotCount(data)).toBeLessThanOrEqual(2);
    // Well spaced, not two adjacent slots.
    expect(data.suggestedSlots[0]?.localTime).toBe('09:00');
    expect(data.suggestedSlots[1]?.localTime).not.toBe('09:30');
  });

  it('narrows to a preferred time / window, still capped at 2', async () => {
    const conv = await sandboxConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const preferred = CheckData.parse(
      ToolOk.parse(
        await tools.execute('check_availability', {
          serviceId: haircutId,
          date: day(4),
          preferredTime: '14:00',
        }),
      ).data,
    );
    expect(preferred.suggestedSlots.map((s) => s.localTime)).toContain('14:00');
    expect(preferred.suggestedSlots.length).toBeLessThanOrEqual(2);

    const after = CheckData.parse(
      ToolOk.parse(
        await tools.execute('check_availability', {
          serviceId: haircutId,
          date: day(4),
          afterTime: '16:00',
        }),
      ).data,
    );
    expect(after.suggestedSlots.length).toBeGreaterThan(0);
    expect(after.suggestedSlots.length).toBeLessThanOrEqual(2);
    for (const s of after.suggestedSlots) expect(s.localTime >= '16:00').toBe(true);
    expect(after.matchingCount).toBeLessThan(after.totalAvailableCount);
  });

  it('books exactly the offered slot from its localDate + localTime (no UTC drift)', async () => {
    const conv = await freshChatConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const offered = CheckData.parse(
      ToolOk.parse(
        await tools.execute('check_availability', {
          serviceId: haircutId,
          date: day(5),
          preferredTime: '10:00',
        }),
      ).data,
    ).suggestedSlots.find((s) => s.localTime === '10:00');
    if (offered === undefined) throw new Error('10:00 should be offered on an open day');

    const booked = ToolOk.parse(
      await tools.execute('book_appointment', {
        serviceId: haircutId,
        date: offered.localDate,
        time: offered.localTime,
        customerName: 'Slot Roundtrip',
      }),
    );
    const data = z
      .object({ bookingId: z.uuid(), localTime: z.string(), localEndTime: z.string() })
      .parse(booked.data);
    expect(booked.data).not.toHaveProperty('startAt');
    expect(data.localTime).toBe('10:00');
    expect(data.localEndTime).toBe(offered.localEndTime);
    const row = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.booking.findUniqueOrThrow({ where: { id: data.bookingId }, select: { startAt: true } }),
    );
    expect(row.startAt.toISOString()).toBe(at(day(5), '10:00'));
  });
});

describe('Waitlist', () => {
  let entryId: string;

  it('join_waitlist creates one entry, notifies managers by email, and dedupes retries', async () => {
    const conv = await freshChatConversation(salon);
    const tools = toolsFor(salon.me.tenant.id, conv);
    const args = {
      serviceId: fullDayId,
      preferredDate: day(2),
      preferredTimeNote: 'after 18:00',
      customerName: 'Wait Lister',
      customerEmail: 'wait@example.com',
    };
    const before = mail.deliveries.length;
    const first = WaitlistedData.parse(
      ToolOk.parse(await tools.execute('join_waitlist', args)).data,
    );
    expect(first.status).toBe('waitlisted');
    entryId = first.waitlistEntryId;
    expect(tools.lastAction()?.action).toBe('waitlisted');

    const notices = mail.deliveries.slice(before);
    expect(notices.map((n) => n.to)).toEqual([salon.email]);
    expect(notices[0]?.text).toContain('Wait Lister');
    expect(notices[0]?.text).not.toContain('wait@example.com');

    const retry = WaitlistedData.parse(
      ToolOk.parse(await tools.execute('join_waitlist', args)).data,
    );
    expect(retry).toEqual({ status: 'already_waitlisted', waitlistEntryId: entryId });
    expect(mail.deliveries).toHaveLength(before + 1);
  });

  it('join_waitlist only backfills the chat contact, never overwrites a known customer', async () => {
    // The owner's sandbox contact already carries "Lilit" from an earlier booking.
    const conv = await sandboxConversation(salon);
    const result = await toolsFor(salon.me.tenant.id, conv).execute('join_waitlist', {
      preferredDate: day(9),
      customerName: 'Someone Else',
      customerEmail: 'someone@example.com',
    });
    expect(WaitlistedData.parse(ToolOk.parse(result).data).status).toBe('waitlisted');
    const contact = await withTenantContext(salon.me.tenant.id, (tx) =>
      tx.contact.findUniqueOrThrow({
        where: { id: conv.contactId },
        select: { displayName: true, email: true },
      }),
    );
    expect(contact).toEqual({ displayName: 'Lilit', email: 'lilit@example.com' });
  });

  it('serializes concurrent retries into exactly one row', async () => {
    const conv = await sandboxConversation(other);
    const args = { preferredDate: day(6), customerName: 'Racer' };
    await Promise.all(
      Array.from({ length: 5 }, () =>
        toolsFor(other.me.tenant.id, conv).execute('join_waitlist', args),
      ),
    );
    const rows = await withTenantContext(other.me.tenant.id, (tx) =>
      tx.waitlistEntry.findMany({ where: { contactId: conv.contactId, preferredDate: day(6) } }),
    );
    expect(rows).toHaveLength(1);
  });

  it('still creates the entry when the manager email fails', async () => {
    // Another workspace: sandbox chats of one user share a single contact.
    const conv = await sandboxConversation(other);
    mail.failNext(5);
    const result = await toolsFor(other.me.tenant.id, conv).execute('join_waitlist', {
      customerName: 'Email Outage',
    });
    mail.failNext(0);
    expect(WaitlistedData.parse(ToolOk.parse(result).data).status).toBe('waitlisted');
  });

  it('GET / PATCH /api/v1/waitlist work for members and are tenant-isolated', async () => {
    const list = WaitlistPageSchema.parse(
      (await salon.agent.get('/api/v1/waitlist?status=OPEN').expect(200)).body,
    );
    const entry = list.items.find((i) => i.id === entryId);
    expect(entry).toMatchObject({
      status: 'OPEN',
      customerName: 'Wait Lister',
      customerEmail: 'wait@example.com',
      serviceName: 'Full detailing',
      preferredDate: day(2),
    });

    // A second (staff-created, name-only) entry so the cursor has a next page.
    const walkIn = await waitlistService.create(
      salon.me.tenant.id,
      { contact: { name: 'Walk-in' }, preferredTimeNote: 'any morning' },
      { kind: 'HUMAN', userId: salon.me.user.id },
      'corr-walk-in',
    );
    expect(walkIn.created).toBe(true);
    const page = WaitlistPageSchema.parse(
      (await salon.agent.get('/api/v1/waitlist?limit=1').expect(200)).body,
    );
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    const next = WaitlistPageSchema.parse(
      (
        await salon.agent
          .get(`/api/v1/waitlist?limit=1&cursor=${encodeURIComponent(page.nextCursor ?? '')}`)
          .expect(200)
      ).body,
    );
    expect(next.items[0]?.id).not.toBe(page.items[0]?.id);

    const foreign = WaitlistPageSchema.parse(
      (await other.agent.get('/api/v1/waitlist').expect(200)).body,
    );
    expect(foreign.items.some((i) => i.id === entryId)).toBe(false);
    const foreignPatch = await other.agent
      .patch(`/api/v1/waitlist/${entryId}`)
      .send({ status: 'CANCELLED' });
    expect(foreignPatch.status).toBe(404);
    expect(errorCode(foreignPatch)).toBe('NOT_FOUND');

    const agent = await fixtures.addMemberAndLogin(app, salon.me.tenant.id, 'AGENT', 'wl-agent');
    const patched = WaitlistEntrySchema.parse(
      (
        await agent.agent
          .patch(`/api/v1/waitlist/${entryId}`)
          .send({ status: 'NOTIFIED' })
          .expect(200)
      ).body,
    );
    expect(patched.status).toBe('NOTIFIED');
    const invalid = await agent.agent.patch(`/api/v1/waitlist/${entryId}`).send({ status: 'DONE' });
    expect(invalid.status).toBe(400);

    const notified = WaitlistPageSchema.parse(
      (await salon.agent.get('/api/v1/waitlist?status=NOTIFIED').expect(200)).body,
    );
    expect(notified.items.map((i) => i.id)).toContain(entryId);
    expect(await auditRows(salon.me.tenant.id, 'waitlist.status_changed')).toHaveLength(1);
  });
});

describe('24/7 mode', () => {
  it('offers night slots and accepts a 02:00 booking that is not after-hours', async () => {
    const owner = await fixtures.registerOwner(app, 'h24');
    // Registration default: Mon–Fri 09:00–18:00. 24/7 bypasses it entirely.
    await owner.agent.patch('/api/v1/ai-config').send({ is24x7: true }).expect(200);
    const service = await createService(owner.agent, 'Room cleaning', 60);

    const availability = AvailabilityResponseSchema.parse(
      (
        await owner.agent
          .get(`/api/v1/bookings/availability?serviceId=${service.id}&date=${day(3)}`)
          .expect(200)
      ).body,
    );
    if (availability.mode === 'MULTI_DAY') throw new Error('expected hourly availability');
    expect(availability.closed).toBe(false);
    expect(availability.slots).toHaveLength(48);
    expect(availability.slots.map((s) => s.startAt)).toContain(at(day(3), '02:00'));

    const res = await owner.agent
      .post('/api/v1/bookings')
      .send({ serviceId: service.id, startAt: at(day(3), '02:00'), customerName: 'Night Guest' })
      .expect(201);
    expect(BookingSchema.parse(res.body).isAfterHoursBooking).toBe(false);
  });
});
