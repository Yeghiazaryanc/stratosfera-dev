/**
 * Idempotent demo seed: "Aura Beauty Studio" (Yerevan).
 *
 *   pnpm --filter @stratosfera/db seed:demo
 *
 * Runs as the runtime role (stratosfera_app) — every tenant-scoped write goes
 * through withTenantContext, so RLS is exercised, never bypassed. Fixed UUIDs
 * make every row upsertable; re-running resets the demo data to this state.
 */
import type { Prisma } from '@prisma/client';
import { type BusinessHours, BusinessHoursSchema } from '@stratosfera/shared';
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
}

/** AMD has 0 minor-unit decimals: priceMinor === price in dram. */
const DEMO_SERVICES: readonly DemoService[] = [
  {
    id: '6f1d2b7e-0001-4c3e-9d8a-a0b1c2d3e4f5',
    name: "Կանացի սանրվածք / Women's haircut",
    description: 'Wash, cut and blow-dry styling by a senior stylist.',
    durationMinutes: 60,
    priceMinor: 12_000,
  },
  {
    id: '6f1d2b7e-0002-4c3e-9d8a-a0b1c2d3e4f5',
    name: "Տղամարդու սանրվածք / Men's haircut",
    description: 'Classic or fade cut, includes wash and styling.',
    durationMinutes: 40,
    priceMinor: 7_000,
  },
  {
    id: '6f1d2b7e-0003-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Մազերի ներկում / Hair coloring',
    description: 'Full single-tone coloring with premium ammonia-free dye (medium length).',
    durationMinutes: 150,
    priceMinor: 35_000,
  },
  {
    id: '6f1d2b7e-0004-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Մատնահարդարում / Gel manicure',
    description: 'Hygienic manicure with long-lasting gel polish.',
    durationMinutes: 75,
    priceMinor: 10_000,
  },
  {
    id: '6f1d2b7e-0005-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Ոտնահարդարում / Pedicure',
    description: 'Spa pedicure with polish of your choice.',
    durationMinutes: 90,
    priceMinor: 13_000,
  },
  {
    id: '6f1d2b7e-0006-4c3e-9d8a-a0b1c2d3e4f5',
    name: 'Դեմքի խնամք / Facial treatment',
    description: 'Deep cleansing facial with hydrating mask.',
    durationMinutes: 60,
    priceMinor: 18_000,
  },
];

const AI_CONFIG = {
  personaName: 'Անի (Ani)',
  toneOfVoice: 'friendly_professional',
  supportedLanguages: ['hy', 'ru', 'en'],
  businessHours: DEMO_BUSINESS_HOURS,
  fallbackMessage:
    'Շնորհակալություն հաղորդագրության համար։ Մեր ադմինիստրատորը շուտով կկապվի Ձեզ հետ։',
  visionEnabled: false,
  llmModel: 'gpt-4o-mini',
  temperature: 0.3,
  maxTokensPerReply: 500,
  monthlyTokenBudget: 2_000_000,
  systemPromptOverride: null,
} satisfies Omit<Prisma.AiConfigUncheckedCreateInput, 'tenantId'>;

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
        currency: 'AMD',
        isActive: true,
      };
      await tx.service.upsert({
        where: { id: service.id },
        create: { id: service.id, tenantId: DEMO_TENANT_ID, ...data },
        update: data,
      });
    }

    await tx.auditLog.create({
      data: {
        tenantId: DEMO_TENANT_ID,
        actorUserId: owner.id,
        action: 'demo.seeded',
        resourceType: 'tenant',
        resourceId: DEMO_TENANT_ID,
        metadata: { services: DEMO_SERVICES.length },
      },
    });
  });

  log(
    `Aura Beauty Studio ready (tenant ${DEMO_TENANT_ID}, ${String(DEMO_SERVICES.length)} services)`,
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
