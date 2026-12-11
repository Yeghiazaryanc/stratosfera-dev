import { withTenantContext } from '@stratosfera/db';
import {
  CreateServiceRequestSchema,
  IdParamsSchema,
  ListServicesQuerySchema,
  MANAGER_ROLES,
  UpdateServiceRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { toServiceDto } from '../shared/dto';
import { parseIdParams } from '../shared/params';
import { createService, deactivateService, listServices, updateService } from './services.service';

export function createServicesRouter(authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate);
  const managersOnly = requireRole(...MANAGER_ROLES);

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const query = ListServicesQuerySchema.parse(req.query);
    res.json(await withTenantContext(tenantId, (tx) => listServices(tx, query)));
  });

  router.post('/', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const input = CreateServiceRequestSchema.parse(req.body);
    const row = await withTenantContext(auth.tenantId, (tx) =>
      createService(tx, auth, input, req.correlationId),
    );
    res.status(201).json(toServiceDto(row));
  });

  router.patch('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Service');
    const patch = UpdateServiceRequestSchema.parse(req.body);
    const row = await withTenantContext(auth.tenantId, (tx) =>
      updateService(tx, auth, id, patch, req.correlationId),
    );
    res.json(toServiceDto(row));
  });

  router.delete('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Service');
    const row = await withTenantContext(auth.tenantId, (tx) =>
      deactivateService(tx, auth, id, req.correlationId),
    );
    res.json(toServiceDto(row));
  });

  return router;
}
