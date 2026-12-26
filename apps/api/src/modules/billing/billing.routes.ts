import {
  type CancelResponse,
  CheckoutRequestSchema,
  CheckoutResponseSchema,
  MANAGER_ROLES,
  PortalResponseSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { tenantRateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import type { BillingService } from './billing.service';

export function createBillingRouter(deps: {
  authenticate: RequestHandler;
  billingService: BillingService;
  rateLimiter: RateLimiter;
  checkoutRateLimit: RateLimitRule;
}): Router {
  const { billingService } = deps;
  const router = Router();
  router.use(deps.authenticate);

  // All roles may see the plan and usage (agents need to understand a paused AI).
  router.get('/', async (req, res) => {
    res.json(await billingService.getSummary(getAuth(req).tenantId));
  });

  // Billing mutations: OWNER | ADMIN only (object-level RBAC on top of RLS).
  const checkoutLimiter = tenantRateLimit(deps.rateLimiter, [
    ['billing-checkout', deps.checkoutRateLimit],
  ]);
  router.post('/checkout', requireRole(...MANAGER_ROLES), checkoutLimiter, async (req, res) => {
    const { plan } = CheckoutRequestSchema.parse(req.body);
    const result = await billingService.checkout(getAuth(req), plan, req.correlationId);
    res.json(CheckoutResponseSchema.parse(result));
  });

  router.post('/portal', requireRole(...MANAGER_ROLES), async (req, res) => {
    const result = await billingService.portal(getAuth(req), req.correlationId);
    res.json(PortalResponseSchema.parse(result));
  });

  router.post('/cancel', requireRole(...MANAGER_ROLES), async (req, res) => {
    const billing = await billingService.cancel(getAuth(req), req.correlationId);
    const body: CancelResponse = { billing };
    res.json(body);
  });

  return router;
}
