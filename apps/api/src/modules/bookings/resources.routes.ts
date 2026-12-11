import { withTenantContext } from '@stratosfera/db';
import {
  CreateBookingResourceRequestSchema,
  IdParamsSchema,
  ListBookingResourcesQuerySchema,
  MANAGER_ROLES,
  UpdateBookingResourceRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import {
  createResource,
  deactivateResource,
  listResources,
  updateResource,
} from './resources.service';

/** `/api/v1/booking-resources` — specialists, tables, rooms and courts. */
export function createBookingResourcesRouter(authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate);
  const managersOnly = requireRole(...MANAGER_ROLES);

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const { activeOnly } = ListBookingResourcesQuerySchema.parse(req.query);
    const items = await withTenantContext(tenantId, (tx) =>
      listResources(tx, tenantId, activeOnly),
    );
    res.json({ items });
  });

  router.post('/', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const input = CreateBookingResourceRequestSchema.parse(req.body);
    const dto = await withTenantContext(auth.tenantId, (tx) =>
      createResource(tx, auth, input, req.correlationId),
    );
    res.status(201).json(dto);
  });

  router.patch('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Resource');
    const patch = UpdateBookingResourceRequestSchema.parse(req.body);
    const dto = await withTenantContext(auth.tenantId, (tx) =>
      updateResource(tx, auth, id, patch, req.correlationId),
    );
    res.json(dto);
  });

  router.delete('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Resource');
    const dto = await withTenantContext(auth.tenantId, (tx) =>
      deactivateResource(tx, auth, id, req.correlationId),
    );
    res.json(dto);
  });

  return router;
}
