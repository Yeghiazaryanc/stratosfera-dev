import { randomUUID } from 'node:crypto';
import {
  AvailabilityQuerySchema,
  CancelBookingRequestSchema,
  CreateBookingRequestSchema,
  IdParamsSchema,
  ListBookingsQuerySchema,
  RescheduleBookingRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { AvailabilityService } from './availability.service';
import type { BookingService } from './booking.service';

export interface BookingsRouterDeps {
  authenticate: RequestHandler;
  bookingService: BookingService;
  availabilityService: AvailabilityService;
}

/** `/api/v1/bookings` — all members may view and manage appointments. */
export function createBookingsRouter(deps: BookingsRouterDeps): Router {
  const { bookingService, availabilityService } = deps;
  const router = Router();
  router.use(deps.authenticate);

  router.get('/availability', async (req, res) => {
    const { tenantId } = getAuth(req);
    const query = AvailabilityQuerySchema.parse(req.query);
    res.json(await availabilityService.getAvailability(tenantId, query, req.correlationId));
  });

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const query = ListBookingsQuerySchema.parse(req.query);
    res.json(await bookingService.list(tenantId, query));
  });

  router.post('/', async (req, res) => {
    const auth = getAuth(req);
    const body = CreateBookingRequestSchema.parse(req.body);
    const result = await bookingService.create(
      auth.tenantId,
      {
        serviceId: body.serviceId,
        ...(body.startAt !== undefined && { startAt: new Date(body.startAt) }),
        ...(body.checkInDate !== undefined && { checkInDate: body.checkInDate }),
        ...(body.checkOutDate !== undefined && { checkOutDate: body.checkOutDate }),
        ...(body.resourceId !== undefined && { resourceId: body.resourceId }),
        ...(body.partySize !== undefined && { partySize: body.partySize }),
        ...(body.adultsCount !== undefined && { adultsCount: body.adultsCount }),
        ...(body.childrenCount !== undefined && { childrenCount: body.childrenCount }),
        ...(body.quantity !== undefined && { quantity: body.quantity }),
        customerName: body.customerName,
        ...(body.customerPhone !== undefined && { customerPhone: body.customerPhone }),
        ...(body.customerEmail !== undefined && { customerEmail: body.customerEmail }),
        ...(body.notes !== undefined && body.notes !== '' && { notes: body.notes }),
        idempotencyKey: body.idempotencyKey ?? `api:${randomUUID()}`,
      },
      { kind: 'HUMAN', userId: auth.userId },
      req.correlationId,
    );
    res.status(result.created ? 201 : 200).json(result.booking);
  });

  router.patch('/:id/reschedule', async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Booking');
    const body = RescheduleBookingRequestSchema.parse(req.body);
    const result = await bookingService.reschedule(
      auth.tenantId,
      id,
      {
        ...(body.startAt !== undefined && { startAt: new Date(body.startAt) }),
        ...(body.checkInDate !== undefined && { checkInDate: body.checkInDate }),
        ...(body.checkOutDate !== undefined && { checkOutDate: body.checkOutDate }),
        ...(body.resourceId !== undefined && { resourceId: body.resourceId }),
      },
      { kind: 'HUMAN', userId: auth.userId },
      req.correlationId,
    );
    res.json(result.booking);
  });

  router.patch('/:id/cancel', async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Booking');
    const body = CancelBookingRequestSchema.parse(req.body ?? {});
    res.json(
      await bookingService.cancel(
        auth.tenantId,
        id,
        { kind: 'HUMAN', userId: auth.userId },
        body.reason,
        req.correlationId,
      ),
    );
  });

  return router;
}
