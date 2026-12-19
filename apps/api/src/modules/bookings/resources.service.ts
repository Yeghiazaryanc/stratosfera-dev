import { type BookingResourceRow, type Prisma, isExclusionViolation } from '@stratosfera/db';
import {
  AppError,
  type BookingResourceDto,
  BookingResourceSchema,
  type CreateBookingResourceRequest,
  type UpdateBookingResourceRequest,
} from '@stratosfera/shared';
import type { AuthContext } from '../auth/auth-context';
import { changedKeys, writeAudit } from '../shared/audit';

type Tx = Prisma.TransactionClient;

export const DEFAULT_RESOURCE_NAME = 'Default';

export function toBookingResourceDto(row: BookingResourceRow): BookingResourceDto {
  return BookingResourceSchema.parse({
    id: row.id,
    name: row.name,
    kind: row.kind,
    capacity: row.capacity,
    unitCapacity: row.unitCapacity,
    category: row.category,
    googleCalendarId: row.googleCalendarId,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/**
 * Lazily guarantees every tenant has at least one bookable resource, so a
 * fresh workspace can take bookings immediately. Serialized per tenant with a
 * transaction-scoped advisory lock (no duplicate defaults under concurrency).
 */
export async function ensureDefaultResource(tx: Tx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId} || ':resources'))`;
  const existing = await tx.bookingResource.findFirst({
    where: { tenantId },
    select: { id: true },
  });
  if (existing !== null) return;
  await tx.bookingResource.create({
    data: { tenantId, name: DEFAULT_RESOURCE_NAME, kind: 'SPECIALIST', capacity: 1 },
  });
}

export async function listResources(
  tx: Tx,
  tenantId: string,
  activeOnly: boolean,
): Promise<BookingResourceDto[]> {
  await ensureDefaultResource(tx, tenantId);
  const rows = await tx.bookingResource.findMany({
    where: { tenantId, ...(activeOnly && { isActive: true }) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 200,
  });
  return rows.map(toBookingResourceDto);
}

async function findOwnResource(tx: Tx, tenantId: string, id: string): Promise<BookingResourceRow> {
  const row = await tx.bookingResource.findFirst({ where: { id, tenantId } });
  if (row === null) throw new AppError('NOT_FOUND', 'Resource not found');
  return row;
}

export async function createResource(
  tx: Tx,
  auth: AuthContext,
  input: CreateBookingResourceRequest,
  correlationId: string,
): Promise<BookingResourceDto> {
  const row = await tx.bookingResource.create({
    data: {
      tenantId: auth.tenantId,
      name: input.name,
      kind: input.kind,
      capacity: input.capacity,
      unitCapacity: input.unitCapacity,
      category: input.category ?? null,
      googleCalendarId: input.googleCalendarId ?? null,
      isActive: input.isActive,
    },
  });
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'booking_resource.created',
    resourceType: 'booking_resource',
    resourceId: row.id,
    metadata: { kind: row.kind, capacity: row.capacity, unitCapacity: row.unitCapacity },
    correlationId,
  });
  return toBookingResourceDto(row);
}

export async function updateResource(
  tx: Tx,
  auth: AuthContext,
  id: string,
  patch: UpdateBookingResourceRequest,
  correlationId: string,
): Promise<BookingResourceDto> {
  // Booking lock BEFORE the row lock: the unit-capacity trigger takes the same
  // advisory lock, so this order can never deadlock with a concurrent booking.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${auth.tenantId} || ':booking'))`;
  await findOwnResource(tx, auth.tenantId, id);
  let row: BookingResourceRow;
  try {
    row = await tx.bookingResource.update({
      where: { id },
      data: {
        ...(patch.name !== undefined && { name: patch.name }),
        ...(patch.kind !== undefined && { kind: patch.kind }),
        ...(patch.capacity !== undefined && { capacity: patch.capacity }),
        ...(patch.unitCapacity !== undefined && { unitCapacity: patch.unitCapacity }),
        ...(patch.category !== undefined && { category: patch.category }),
        ...(patch.googleCalendarId !== undefined && { googleCalendarId: patch.googleCalendarId }),
        ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      },
    });
  } catch (err: unknown) {
    // DB guard: fewer units than are already booked at the same time.
    if (
      isExclusionViolation(err, 'booking_resources_unit_capacity_peak') ||
      isExclusionViolation(err, 'bookings_no_overlap_confirmed')
    ) {
      const message = 'Upcoming bookings already use more units at the same time';
      throw new AppError('VALIDATION_ERROR', message, {
        fieldErrors: { unitCapacity: [message] },
        cause: err,
      });
    }
    throw err;
  }
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'booking_resource.updated',
    resourceType: 'booking_resource',
    resourceId: row.id,
    metadata: { changed: changedKeys(patch) },
    correlationId,
  });
  return toBookingResourceDto(row);
}

/** Soft delete: past and upcoming bookings keep referencing the resource. */
export async function deactivateResource(
  tx: Tx,
  auth: AuthContext,
  id: string,
  correlationId: string,
): Promise<BookingResourceDto> {
  await findOwnResource(tx, auth.tenantId, id);
  const row = await tx.bookingResource.update({ where: { id }, data: { isActive: false } });
  await writeAudit(tx, {
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    action: 'booking_resource.deactivated',
    resourceType: 'booking_resource',
    resourceId: row.id,
    correlationId,
  });
  return toBookingResourceDto(row);
}
