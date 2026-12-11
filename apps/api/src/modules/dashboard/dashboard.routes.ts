import { withTenantContext } from '@stratosfera/db';
import { type RequestHandler, Router } from 'express';
import { getAuth } from '../auth/auth-context';
import { getDashboardSummary } from './dashboard.service';

export function createDashboardRouter(authenticate: RequestHandler, now: () => Date): Router {
  const router = Router();
  router.use(authenticate);

  // All roles (OWNER | ADMIN | AGENT) may read the overview.
  router.get('/summary', async (req, res) => {
    const { tenantId } = getAuth(req);
    res.json(await withTenantContext(tenantId, (tx) => getDashboardSummary(tx, tenantId, now())));
  });

  return router;
}
