import type { Prisma, ServiceRow } from '@stratosfera/db';
import {
  AppError,
  type CreateServiceRequest,
  type ListServicesQuery,
  type ServicePage,
  type UpdateServiceRequest,
} from '@stratosfera/shared';
import { decodeCursor, encodeCursor } from '../../lib/cursor';
import type { AuthContext } from '../auth/auth-context';
import { changedKeys, writeAudit } from '../shared/audit';
import { toServiceDto } from '../shared/dto';

type Tx = Prisma.TransactionClient;

/** Catalog order: oldest first, keyset-paginated on (createdAt, id). */
export async function listServices(tx: Tx, query: ListServicesQuery): Promise<ServicePage> {
  const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
  const rows = await tx.service.findMany({
    where: {
      ...(query.activeOnly && { isActive: true }),
      ...(cursor !== null && {
        OR: [
          { createdAt: { gt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { gt: cursor.id } },
        ],
      }),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map(toServiceDto),
    nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null,
  };
}

/** RLS hides other tenants' rows, so a foreign id is indistinguishable from a missing one (404). */
async function findOwnedService(tx: Tx, id: string): Promise<ServiceRow> {
  const row = await tx.service.findFirst({ where: { id } });
  if (row === null) throw new AppError('NOT_FOUND', 'Service not found');
  return row;
}

export async function createService(
  tx: Tx,
  auth: AuthContext,
  input: CreateServiceRequest,
  correlationId: string,
): Promise<ServiceRow> {
  const row = await tx.service.create({
    data: {
      tenantId: auth.tenantId,
      name: input.name,
      description: input.description ?? null,
      durationMinutes: input.durationMinutes,
      priceMinor: input.priceMinor,
      currency: input.currency,
      category: input.category ?? null,
      isActive: input.isActive,
    },
  });
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'service.created',
    resourceType: 'service',
    resourceId: row.id,
    correlationId,
  });
  return row;
}

export async function updateService(
  tx: Tx,
  auth: AuthContext,
  id: string,
  p: UpdateServiceRequest,
  correlationId: string,
): Promise<ServiceRow> {
  await findOwnedService(tx, id);
  const row = await tx.service.update({
    where: { id },
    data: {
      ...(p.name !== undefined && { name: p.name }),
      ...(p.description !== undefined && { description: p.description }),
      ...(p.durationMinutes !== undefined && { durationMinutes: p.durationMinutes }),
      ...(p.priceMinor !== undefined && { priceMinor: p.priceMinor }),
      ...(p.currency !== undefined && { currency: p.currency }),
      ...(p.category !== undefined && { category: p.category }),
      ...(p.isActive !== undefined && { isActive: p.isActive }),
    },
  });
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'service.updated',
    resourceType: 'service',
    resourceId: id,
    metadata: { changed: changedKeys(p) },
    correlationId,
  });
  return row;
}

/** Soft-deactivates (bookings keep their service reference). Idempotent. */
export async function deactivateService(
  tx: Tx,
  auth: AuthContext,
  id: string,
  correlationId: string,
): Promise<ServiceRow> {
  await findOwnedService(tx, id);
  const row = await tx.service.update({ where: { id }, data: { isActive: false } });
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'service.deactivated',
    resourceType: 'service',
    resourceId: id,
    correlationId,
  });
  return row;
}
