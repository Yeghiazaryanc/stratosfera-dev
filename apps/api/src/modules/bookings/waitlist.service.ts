import { type Prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type ListWaitlistQuery,
  type WaitlistEntryDto,
  WaitlistEntrySchema,
  type WaitlistPage,
  type WaitlistStatus,
} from '@stratosfera/shared';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { EmailProvider } from '../notifications/email-provider';
import { waitlistManagerEmail } from '../notifications/email-messages';
import { writeAudit } from '../shared/audit';
import { type BookingActor, type ContactDetails, resolveContact } from './booking.service';

type Tx = Prisma.TransactionClient;

const WAITLIST_INCLUDE = {
  contact: { select: { displayName: true, phone: true, email: true } },
  service: { select: { name: true } },
} as const;
type WaitlistWithRelations = Prisma.WaitlistEntryGetPayload<{ include: typeof WAITLIST_INCLUDE }>;

export function toWaitlistDto(row: WaitlistWithRelations): WaitlistEntryDto {
  return WaitlistEntrySchema.parse({
    id: row.id,
    status: row.status,
    contactId: row.contactId,
    customerName: row.contact.displayName,
    customerPhone: row.contact.phone,
    customerEmail: row.contact.email,
    serviceId: row.serviceId,
    serviceName: row.service?.name ?? null,
    preferredDate: row.preferredDate,
    preferredTimeNote: row.preferredTimeNote,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

export interface CreateWaitlistInput {
  contact: ContactDetails;
  serviceId?: string;
  preferredDate?: string;
  preferredTimeNote?: string;
  notes?: string;
}

export interface WaitlistCreateResult {
  entry: WaitlistEntryDto;
  /** False when an identical OPEN entry already existed (retried chat turn). */
  created: boolean;
}

export interface WaitlistServiceDeps {
  emailProvider: EmailProvider;
  /** Dashboard origin for the manager email link (e.g. https://app.stratosfera.io). */
  webOrigin: string;
  logger: Logger;
}

// ---------------------------------------------------------------------------
// Cursor over (createdAt DESC, id DESC)
// ---------------------------------------------------------------------------

const WaitlistCursorSchema = z.object({ c: z.iso.datetime(), i: z.uuid() });

function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ c: row.createdAt.toISOString(), i: row.id })).toString(
    'base64url',
  );
}

function decodeCursor(raw: string): { createdAt: Date; id: string } {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch (err: unknown) {
    throw new AppError('VALIDATION_ERROR', 'Invalid cursor', {
      fieldErrors: { cursor: ['Invalid or expired cursor'] },
      cause: err,
    });
  }
  const parsed = WaitlistCursorSchema.safeParse(json);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', 'Invalid cursor', {
      fieldErrors: { cursor: ['Invalid or expired cursor'] },
    });
  }
  return { createdAt: new Date(parsed.data.c), id: parsed.data.i };
}

/** Serializes waitlist writes of one contact (concurrent chat retries can never duplicate). */
async function lockContactWaitlist(tx: Tx, tenantId: string, contactId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId} || ':waitlist:' || ${contactId}))`;
}

interface ManagerNotice {
  recipients: string[];
  locale: 'en' | 'hy';
  businessName: string;
}

export function createWaitlistService(deps: WaitlistServiceDeps) {
  const { emailProvider, logger } = deps;
  const dashboardUrl = new URL('/bookings?tab=waitlist', deps.webOrigin).toString();

  /** Best-effort, strictly outside any TX: an email outage never fails the waitlist entry. */
  async function notifyManagers(
    tenantId: string,
    entry: WaitlistEntryDto,
    notice: ManagerNotice,
    correlationId: string,
  ): Promise<void> {
    const email = waitlistManagerEmail(notice.locale, {
      businessName: notice.businessName,
      customerName: entry.customerName ?? '—',
      serviceName: entry.serviceName,
      preferredDate: entry.preferredDate,
      preferredTimeNote: entry.preferredTimeNote,
      dashboardUrl,
    });
    const results = await Promise.allSettled(
      notice.recipients.map((to) => emailProvider.send({ to, ...email })),
    );
    const failed = results.filter((r) => r.status === 'rejected').length;
    if (failed > 0) {
      logger.warn(
        { tenantId, waitlistEntryId: entry.id, failed, total: results.length, correlationId },
        'waitlist.notify_failed',
      );
    } else {
      logger.info(
        { tenantId, waitlistEntryId: entry.id, recipients: results.length, correlationId },
        'waitlist managers notified',
      );
    }
  }

  return {
    async create(
      tenantId: string,
      input: CreateWaitlistInput,
      actor: BookingActor,
      correlationId: string,
    ): Promise<WaitlistCreateResult> {
      const outcome = await withTenantContext(tenantId, async (tx) => {
        const { contactId } = await resolveContact(tx, tenantId, actor, input.contact);
        // Lock BEFORE the duplicate check so concurrent retries serialize.
        await lockContactWaitlist(tx, tenantId, contactId);
        if (input.serviceId !== undefined) {
          const service = await tx.service.findFirst({
            where: { id: input.serviceId, tenantId, isActive: true },
            select: { id: true },
          });
          if (service === null) throw new AppError('NOT_FOUND', 'Service not found');
        }
        const existing = await tx.waitlistEntry.findFirst({
          where: {
            tenantId,
            contactId,
            status: 'OPEN',
            serviceId: input.serviceId ?? null,
            preferredDate: input.preferredDate ?? null,
          },
          include: WAITLIST_INCLUDE,
        });
        if (existing !== null) return { row: existing, created: false, notice: null };

        const row = await tx.waitlistEntry.create({
          data: {
            tenantId,
            contactId,
            serviceId: input.serviceId ?? null,
            preferredDate: input.preferredDate ?? null,
            preferredTimeNote: input.preferredTimeNote ?? null,
            notes: input.notes ?? null,
          },
          include: WAITLIST_INCLUDE,
        });
        await writeAudit(tx, {
          tenantId,
          actorUserId: actor.kind === 'HUMAN' ? actor.userId : null,
          action: 'waitlist.created',
          resourceType: 'waitlist_entry',
          resourceId: row.id,
          metadata: {
            by: actor.kind,
            hasService: row.serviceId !== null,
            hasPreferredDate: row.preferredDate !== null,
          },
          correlationId,
        });
        const [tenant, managers] = await Promise.all([
          tx.tenant.findUniqueOrThrow({
            where: { id: tenantId },
            select: { name: true, defaultLanguage: true },
          }),
          tx.tenantMember.findMany({
            where: { tenantId, role: { in: ['OWNER', 'ADMIN'] }, user: { isActive: true } },
            select: { user: { select: { email: true } } },
          }),
        ]);
        const notice: ManagerNotice = {
          recipients: [...new Set(managers.map((m) => m.user.email))],
          locale: tenant.defaultLanguage === 'hy' ? 'hy' : 'en',
          businessName: tenant.name,
        };
        return { row, created: true, notice };
      });

      const entry = toWaitlistDto(outcome.row);
      if (outcome.notice !== null && outcome.notice.recipients.length > 0) {
        await notifyManagers(tenantId, entry, outcome.notice, correlationId);
      }
      return { entry, created: outcome.created };
    },

    async list(tenantId: string, query: ListWaitlistQuery): Promise<WaitlistPage> {
      const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
      const rows = await withTenantContext(tenantId, (tx) =>
        tx.waitlistEntry.findMany({
          where: {
            tenantId,
            ...(query.status !== undefined && { status: query.status }),
            ...(cursor !== null && {
              OR: [
                { createdAt: { lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { lt: cursor.id } },
              ],
            }),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          include: WAITLIST_INCLUDE,
        }),
      );
      const page = rows.slice(0, query.limit);
      const last = page.at(-1);
      return {
        items: page.map(toWaitlistDto),
        nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
      };
    },

    async updateStatus(
      tenantId: string,
      id: string,
      status: WaitlistStatus,
      actorUserId: string,
      correlationId: string,
    ): Promise<WaitlistEntryDto> {
      const row = await withTenantContext(tenantId, async (tx) => {
        const current = await tx.waitlistEntry.findFirst({
          where: { id, tenantId },
          select: { id: true, status: true },
        });
        if (current === null) throw new AppError('NOT_FOUND', 'Waitlist entry not found');
        const updated = await tx.waitlistEntry.update({
          where: { id },
          data: { status },
          include: WAITLIST_INCLUDE,
        });
        if (current.status !== status) {
          await writeAudit(tx, {
            tenantId,
            actorUserId,
            action: 'waitlist.status_changed',
            resourceType: 'waitlist_entry',
            resourceId: id,
            metadata: { from: current.status, to: status },
            correlationId,
          });
        }
        return updated;
      });
      return toWaitlistDto(row);
    },
  };
}

export type WaitlistService = ReturnType<typeof createWaitlistService>;
