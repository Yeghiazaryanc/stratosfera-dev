/**
 * Idempotent demo seed: "Aura Beauty Studio" (Yerevan).
 *
 *   pnpm --filter @stratosfera/db seed:demo
 *
 * Runs as the runtime role (stratosfera_app) — every tenant-scoped write goes
 * through withTenantContext, so RLS is exercised, never bypassed. Fixed UUIDs
 * make every row upsertable; re-running resets the demo data to this state.
 */
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import {
  type BusinessHours,
  BusinessHoursSchema,
  addLocalDays,
  hashEmbedding,
  toLocalDate,
  toPgVectorLiteral,
  weekdayOfLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import { hashPassword } from '@stratosfera/shared/server';
import { disconnectPrisma } from './client';
import { withTenantContext } from './tenant-context';

export const DEMO_TENANT_ID = '6f1d2b7e-4a51-4c3e-9d8a-a0b1c2d3e4f5';
export const DEMO_OWNER_EMAIL = 'demo@stratosfera.io';
const DEMO_OWNER_PASSWORD = 'DemoPass123!';

const open = { enabled: true, open: '10:00', close: '20:00' } as const;

const DEMO_BUSINESS_HOURS: BusinessHours = BusinessHoursSchema.parse({
  mon: open,
  tue: open,
  wed: open,
  thu: open,
  fri: open,
  sat: open,
  sun: { enabled: false, open: '10:00', close: '20:00' },
});

interface DemoService {
  id: string;
  name: string;
  description: string;
  durationMinutes: number;
  priceMinor: number;
  /** Matches resource categories (null → any resource). */
  category: string | null;
}

/** AMD has 0 minor-unit decimals: priceMinor === price in dram. */
const DEMO_SERVICES: readonly DemoService[] = [
  {
    id: '6f1d2b7e-0001-4c3e-9d8a-a0b1c2d3e4f5',
    name: "Կանացի սանրվածք / Women's haircut",
    description: 'Wash, cut and blow-dry styling by a senior stylist.',
    durationMinutes: 60,
    priceMinor: 12_000,
    category: 'Hair',
  },
  {
    id: '6f1d2b7e-0002-4c3e-9d8a-a0b1c2d3e4f5',
    name: "Տղամարդու սանրվածք / Men's haircut",
    description: 'Classic or fade cut, includes wash and styling.',
    durationMinutes: 40,
    priceMinor: 7_000,
    category: 'Hair',
  },
  {
    id: '6f1d2b7e-0003-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Մազերի ներկում / Hair coloring',
    description: 'Full single-tone coloring with premium ammonia-free dye (medium length).',
    durationMinutes: 150,
    priceMinor: 35_000,
    category: 'Hair',
  },
  {
    id: '6f1d2b7e-0004-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Մատնահարդարում / Gel manicure',
    description: 'Hygienic manicure with long-lasting gel polish.',
    durationMinutes: 75,
    priceMinor: 10_000,
    category: 'Nails',
  },
  {
    id: '6f1d2b7e-0005-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Ոտնահարդարում / Pedicure',
    description: 'Spa pedicure with polish of your choice.',
    durationMinutes: 90,
    priceMinor: 13_000,
    category: 'Nails',
  },
  {
    id: '6f1d2b7e-0006-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Դեմքի խնամք / Facial treatment',
    description: 'Deep cleansing facial with hydrating mask.',
    durationMinutes: 60,
    priceMinor: 18_000,
    category: null,
  },
];

const AI_CONFIG = {
  personaName: 'Անի (Ani)',
  toneOfVoice: 'friendly_professional',
  supportedLanguages: ['hy', 'ru', 'en'],
  businessHours: DEMO_BUSINESS_HOURS,
  fallbackMessage:
    'Շնորհակալություն հաղորդագրության համար։ Մեր ադմինիստրատորը շուտով կկապվի Ձեզ հետ։',
  visionEnabled: true,
  llmModel: 'gpt-4o-mini',
  temperature: 0.3,
  maxTokensPerReply: 500,
  monthlyTokenBudget: 2_000_000,
  systemPromptOverride: null,
  bookingMode: 'HOURLY',
  bookingBufferMinutes: 10,
  businessAddress: 'Աբովյան 10, Երևան / 10 Abovyan St, Yerevan',
  googleMapsUrl: 'https://maps.google.com/?q=10+Abovyan+St,+Yerevan',
} satisfies Omit<Prisma.AiConfigUncheckedCreateInput, 'tenantId'>;

const DEMO_TIMEZONE = 'Asia/Yerevan';

/** Starter specialists (each may later be bound to its own Google calendar). */
const DEMO_RESOURCES = [
  {
    id: '6f1d2b7e-0a01-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Master Ani',
    category: 'Hair',
    unitCapacity: 1,
  },
  {
    id: '6f1d2b7e-0a02-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Master Tatev',
    category: 'Hair',
    unitCapacity: 1,
  },
  // Two identical manicure stations: parallel bookings up to 2.
  {
    id: '6f1d2b7e-0a03-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Nail desk',
    category: 'Nails',
    unitCapacity: 2,
  },
] as const;

interface DemoBooking {
  id: string;
  contactId: string;
  contactName: string;
  externalUserId: string;
  serviceIndex: number;
  resourceIndex: number;
  /** Working days ahead of today (skips the closed Sunday). */
  workingDaysAhead: number;
  time: string;
  /** Captured by the AI while the studio was closed. */
  afterHours: boolean;
}

const DEMO_BOOKINGS: readonly DemoBooking[] = [
  {
    id: '6f1d2b7e-0b01-4c3e-9d8a-a0b1c2d3e4f5',
    contactId: '6f1d2b7e-0c01-4c3e-9d8a-a0b1c2d3e4f5',
    contactName: 'Anna Petrosyan',
    externalUserId: 'demo:anna',
    serviceIndex: 0,
    resourceIndex: 0,
    workingDaysAhead: 1,
    time: '11:00',
    afterHours: false,
  },
  {
    id: '6f1d2b7e-0b02-4c3e-9d8a-a0b1c2d3e4f5',
    contactId: '6f1d2b7e-0c02-4c3e-9d8a-a0b1c2d3e4f5',
    contactName: 'Lilit Hakobyan',
    externalUserId: 'demo:lilit',
    serviceIndex: 2,
    resourceIndex: 1,
    workingDaysAhead: 2,
    time: '16:00',
    afterHours: true,
  },
];

/** Local date `n` open days after today (Sunday is closed in the demo schedule). */
function workingDayAhead(n: number): string {
  let date = toLocalDate(new Date(), DEMO_TIMEZONE);
  let remaining = n;
  while (remaining > 0) {
    date = addLocalDays(date, 1);
    if (DEMO_BUSINESS_HOURS[weekdayOfLocalDate(date)].enabled) remaining -= 1;
  }
  return date;
}

async function seedBookings(tx: Prisma.TransactionClient): Promise<void> {
  for (const resource of DEMO_RESOURCES) {
    const data = {
      name: resource.name,
      kind: 'SPECIALIST',
      capacity: 1,
      unitCapacity: resource.unitCapacity,
      category: resource.category,
      isActive: true,
    } as const;
    await tx.bookingResource.upsert({
      where: { id: resource.id },
      create: { id: resource.id, tenantId: DEMO_TENANT_ID, ...data },
      update: data,
    });
  }
  for (const b of DEMO_BOOKINGS) {
    const service = DEMO_SERVICES[b.serviceIndex];
    const resource = DEMO_RESOURCES[b.resourceIndex];
    if (service === undefined || resource === undefined) throw new Error('Invalid demo booking');
    await tx.contact.upsert({
      where: { id: b.contactId },
      create: {
        id: b.contactId,
        tenantId: DEMO_TENANT_ID,
        channelType: 'MANUAL',
        externalUserId: b.externalUserId,
        displayName: b.contactName,
      },
      update: { displayName: b.contactName },
    });
    const startAt = zonedDateTimeToUtc(workingDayAhead(b.workingDaysAhead), b.time, DEMO_TIMEZONE);
    const data = {
      contactId: b.contactId,
      serviceId: service.id,
      resourceId: resource.id,
      bookingMode: 'HOURLY',
      status: 'CONFIRMED',
      startAt,
      endAt: new Date(startAt.getTime() + service.durationMinutes * 60_000),
      estimatedValueMinor: service.priceMinor,
      currency: 'AMD',
      isAfterHoursBooking: b.afterHours,
      bookedBy: b.afterHours ? 'AI' : 'HUMAN',
      calendarSyncStatus: 'NOT_CONNECTED',
    } as const;
    await tx.booking.upsert({
      where: { id: b.id },
      create: { id: b.id, tenantId: DEMO_TENANT_ID, idempotencyKey: `demo-seed-${b.id}`, ...data },
      update: data,
    });
  }
}

interface DemoKnowledgeSource {
  id: string;
  title: string;
  /** Pre-split Q&A chunks (HY / RU / EN), embedded with the deterministic mock embedder. */
  chunks: readonly string[];
}

/**
 * READY out of the box: chunks + mock embeddings are written directly, so RAG
 * works in the sandbox without a worker or an OpenAI key. (With OPENAI_API_KEY
 * set, add your own sources through the UI — they are embedded by OpenAI.)
 */
const DEMO_KNOWLEDGE: readonly DemoKnowledgeSource[] = [
  {
    id: '6f1d2b7e-0101-4c3e-9d8a-a0b1c2d3e4f5',
    title: 'Աշխատանքային կանոններ և կայանատեղի / Studio Policies & Parking',
    chunks: [
      [
        'Կայանատեղի / Parking / Парковка',
        'Հ: Կայանատեղի ունե՞ք։',
        'Պ: Այո, անվճար կայանատեղի կա ստուդիայի բակում՝ Աբովյան 12 հասցեում, մինչև 2 ժամ։',
        'Q: Do you have parking?',
        'A: Yes — free parking is available in the courtyard behind the studio at 12 Abovyan St. for up to 2 hours.',
        'В: Есть ли парковка?',
        'О: Да, бесплатная парковка во дворе студии (ул. Абовяна 12), до 2 часов.',
      ].join('\n'),
      [
        'Ուշացում և չեղարկում / Late arrival & cancellation / Опоздание и отмена',
        'Հ: Ի՞նչ անել, եթե ուշանում եմ։',
        'Պ: Խնդրում ենք զգուշացնել։ 15 րոպեից ավելի ուշացման դեպքում այցը կարող է տեղափոխվել։ Չեղարկեք առնվազն 24 ժամ առաջ։',
        'Q: What if I am late or need to cancel?',
        'A: Please let us know. If you are more than 15 minutes late we may need to reschedule. Cancel at least 24 hours in advance.',
        'В: Что если я опаздываю или хочу отменить запись?',
        'О: Предупредите нас. При опоздании более 15 минут визит может быть перенесён. Отменяйте запись минимум за 24 часа.',
      ].join('\n'),
      [
        'Վճարում / Payment / Оплата',
        'Հ: Ինչպե՞ս կարող եմ վճարել։',
        'Պ: Ընդունում ենք կանխիկ, բանկային քարտեր և Idram։',
        'Q: How can I pay?',
        'A: We accept cash, bank cards and Idram.',
        'В: Как можно оплатить?',
        'О: Принимаем наличные, банковские карты и Idram.',
      ].join('\n'),
    ],
  },
  {
    id: '6f1d2b7e-0102-4c3e-9d8a-a0b1c2d3e4f5',
    title: 'Մազերի ներկման նախապատրաստում / Coloring FAQ',
    chunks: [
      [
        'Ներկումից առաջ / Before coloring / Перед окрашиванием',
        'Հ: Պե՞տք է լվանալ մազերը ներկումից առաջ։',
        'Պ: Ոչ, խորհուրդ ենք տալիս գալ 1–2 օր չլվացված մազերով, որպեսզի գլխամաշկը պաշտպանված լինի։',
        'Q: Should I wash my hair before coloring?',
        'A: No — please come with hair unwashed for 1–2 days; natural oils protect your scalp.',
        'В: Нужно ли мыть голову перед окрашиванием?',
        'О: Нет, приходите с волосами, немытыми 1–2 дня, — это защищает кожу головы.',
      ].join('\n'),
      [
        'Ալերգիայի թեստ / Allergy patch test / Тест на аллергию',
        'Հ: Պե՞տք է ալերգիայի թեստ։',
        'Պ: Առաջին ներկման դեպքում անվճար թեստ ենք անում 48 ժամ առաջ։',
        'Q: Do I need an allergy patch test?',
        'A: For your first coloring we do a free patch test 48 hours before the appointment.',
        'В: Нужен ли тест на аллергию?',
        'О: Перед первым окрашиванием мы бесплатно делаем тест за 48 часов.',
      ].join('\n'),
      [
        'Խնամք ներկումից հետո / Aftercare / Уход после окрашивания',
        'Պ: Մի լվացեք մազերը 48 ժամ և օգտագործեք առանց սուլֆատի շամպուն։',
        'A: Avoid washing your hair for 48 hours and use a sulfate-free shampoo to keep the color vibrant.',
        'О: Не мойте голову 48 часов и используйте шампунь без сульфатов.',
      ].join('\n'),
    ],
  },
];

async function seedKnowledge(tx: Prisma.TransactionClient): Promise<number> {
  let total = 0;
  for (const source of DEMO_KNOWLEDGE) {
    const contentHash = createHash('sha256').update(source.chunks.join('\n\n')).digest('hex');
    const data = {
      title: source.title,
      type: 'FAQ',
      status: 'READY',
      storageKey: null,
      contentHash,
      errorMessage: null,
    } as const;
    await tx.knowledgeSource.upsert({
      where: { id: source.id },
      create: { id: source.id, tenantId: DEMO_TENANT_ID, ...data },
      update: data,
    });
    await tx.knowledgeChunk.deleteMany({ where: { sourceId: source.id } });
    const rows = source.chunks.map(
      (content, index) =>
        Prisma.sql`(gen_random_uuid(), ${DEMO_TENANT_ID}::uuid, ${source.id}::uuid, ${index}, ${content}, ${Math.ceil(content.length / 4)}, ${toPgVectorLiteral(hashEmbedding(content))}::vector(1536))`,
    );
    await tx.$executeRaw`
      INSERT INTO knowledge_chunks (id, tenant_id, source_id, chunk_index, content, token_count, embedding)
      VALUES ${Prisma.join(rows)}`;
    total += rows.length;
  }
  return total;
}

function log(line: string): void {
  process.stdout.write(`[seed:demo] ${line}\n`);
}

export async function seedDemo(): Promise<void> {
  const passwordHash = await hashPassword(DEMO_OWNER_PASSWORD);

  await withTenantContext(DEMO_TENANT_ID, async (tx) => {
    // `users` is a global table (no RLS); upsert by unique email.
    const owner = await tx.user.upsert({
      where: { email: DEMO_OWNER_EMAIL },
      create: { email: DEMO_OWNER_EMAIL, passwordHash, fullName: 'Aura Demo Owner' },
      update: { passwordHash, isActive: true },
    });

    const tenantData = {
      name: 'Aura Beauty Studio',
      slug: 'aura-beauty-yerevan',
      timezone: 'Asia/Yerevan',
      currency: 'AMD',
      defaultLanguage: 'hy',
      status: 'ACTIVE',
    } as const;
    await tx.tenant.upsert({
      where: { id: DEMO_TENANT_ID },
      create: { id: DEMO_TENANT_ID, ...tenantData },
      update: tenantData,
    });

    // Demo workspace showcases every feature (incl. AI voice replies): active VIP.
    const subscriptionData = {
      plan: 'BUSINESS_VIP',
      status: 'ACTIVE',
      trialEndsAt: null,
      cancelAtPeriodEnd: false,
    } as const;
    await tx.subscription.upsert({
      where: { tenantId: DEMO_TENANT_ID },
      create: { tenantId: DEMO_TENANT_ID, ...subscriptionData },
      update: subscriptionData,
    });

    await tx.tenantMember.upsert({
      where: { tenantId_userId: { tenantId: DEMO_TENANT_ID, userId: owner.id } },
      create: { tenantId: DEMO_TENANT_ID, userId: owner.id, role: 'OWNER' },
      update: { role: 'OWNER' },
    });

    await tx.aiConfig.upsert({
      where: { tenantId: DEMO_TENANT_ID },
      create: { tenantId: DEMO_TENANT_ID, ...AI_CONFIG },
      update: AI_CONFIG,
    });

    for (const service of DEMO_SERVICES) {
      const data = {
        name: service.name,
        description: service.description,
        durationMinutes: service.durationMinutes,
        priceMinor: service.priceMinor,
        category: service.category,
        currency: 'AMD',
        isActive: true,
      };
      await tx.service.upsert({
        where: { id: service.id },
        create: { id: service.id, tenantId: DEMO_TENANT_ID, ...data },
        update: data,
      });
    }

    const chunkCount = await seedKnowledge(tx);
    await seedBookings(tx);

    await tx.auditLog.create({
      data: {
        tenantId: DEMO_TENANT_ID,
        actorUserId: owner.id,
        action: 'demo.seeded',
        resourceType: 'tenant',
        resourceId: DEMO_TENANT_ID,
        metadata: {
          services: DEMO_SERVICES.length,
          knowledgeSources: DEMO_KNOWLEDGE.length,
          knowledgeChunks: chunkCount,
          bookingResources: DEMO_RESOURCES.length,
          bookings: DEMO_BOOKINGS.length,
        },
      },
    });
  });

  log(
    `Aura Beauty Studio ready (tenant ${DEMO_TENANT_ID}, ${String(DEMO_SERVICES.length)} services, ${String(DEMO_KNOWLEDGE.length)} READY knowledge sources, ${String(DEMO_RESOURCES.length)} specialists, ${String(DEMO_BOOKINGS.length)} bookings)`,
  );
  log(`Login: ${DEMO_OWNER_EMAIL} / ${DEMO_OWNER_PASSWORD}`);
}

seedDemo()
  .then(async () => {
    await disconnectPrisma();
  })
  .catch(async (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[seed:demo] failed: ${message}\n`);
    await disconnectPrisma();
    process.exitCode = 1;
  });
