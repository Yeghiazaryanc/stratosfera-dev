import {
  ConnectInstagramRequestSchema,
  ConnectWhatsAppRequestSchema,
  DisconnectChannelParamsSchema,
  MANAGER_ROLES,
  SimulateMetaRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { ChannelsService } from './channels.service';

export interface ChannelsRouterDeps {
  authenticate: RequestHandler;
  channelsService: ChannelsService;
  /** `mock` exposes the demo simulator; `graph` answers it with 404. */
  metaMode: 'graph' | 'mock';
  rateLimiter: RateLimiter;
  simulateRateLimit: RateLimitRule;
}

export function createChannelsRouter(deps: ChannelsRouterDeps): Router {
  const { channelsService } = deps;
  const router = Router();
  router.use(deps.authenticate);

  router.get('/', async (req, res) => {
    res.json(await channelsService.list(getAuth(req).tenantId));
  });

  // Channel mutations: OWNER | ADMIN only (object-level RBAC on top of RLS).
  router.post('/meta/whatsapp/connect', requireRole(...MANAGER_ROLES), async (req, res) => {
    const body = ConnectWhatsAppRequestSchema.parse(req.body);
    res.json(await channelsService.connectWhatsApp(getAuth(req), body, req.correlationId));
  });

  router.post('/meta/instagram/connect', requireRole(...MANAGER_ROLES), async (req, res) => {
    const body = ConnectInstagramRequestSchema.parse(req.body);
    res.json(await channelsService.connectInstagram(getAuth(req), body, req.correlationId));
  });

  if (deps.metaMode === 'mock') {
    const simulateLimiter = rateLimit({
      limiter: deps.rateLimiter,
      name: 'meta-simulate',
      rule: deps.simulateRateLimit,
      key: (req) => getAuth(req).tenantId,
    });
    router.post(
      '/meta/simulate',
      requireRole(...MANAGER_ROLES),
      simulateLimiter,
      async (req, res) => {
        const body = SimulateMetaRequestSchema.parse(req.body);
        res.status(202).json(await channelsService.simulate(getAuth(req), body, req.correlationId));
      },
    );
  }

  router.post('/:type/disconnect', requireRole(...MANAGER_ROLES), async (req, res) => {
    const { type } = parseIdParams(req.params, DisconnectChannelParamsSchema, 'Channel');
    await channelsService.disconnect(getAuth(req), type, req.correlationId);
    res.status(204).end();
  });

  return router;
}
