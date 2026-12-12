import {
  ALL_ROLES,
  IdParamsSchema,
  ListWaitlistQuerySchema,
  UpdateWaitlistStatusRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { WaitlistService } from './waitlist.service';

export interface WaitlistRouterDeps {
  authenticate: RequestHandler;
  waitlistService: WaitlistService;
}

/** `/api/v1/waitlist` — every member may view and work the waitlist. */
export function createWaitlistRouter(deps: WaitlistRouterDeps): Router {
  const { waitlistService } = deps;
  const router = Router();
  router.use(deps.authenticate);

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const query = ListWaitlistQuerySchema.parse(req.query);
    res.json(await waitlistService.list(tenantId, query));
  });

  router.patch('/:id', requireRole(...ALL_ROLES), async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Waitlist entry');
    const body = UpdateWaitlistStatusRequestSchema.parse(req.body);
    res.json(
      await waitlistService.updateStatus(
        auth.tenantId,
        id,
        body.status,
        auth.userId,
        req.correlationId,
      ),
    );
  });

  return router;
}
