import {
  CursorPaginationQuerySchema,
  IdParamsSchema,
  SendSandboxMessageRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { SandboxService } from './sandbox.service';

export interface SandboxRouterDeps {
  authenticate: RequestHandler;
  sandboxService: SandboxService;
  rateLimiter: RateLimiter;
  messageRateLimit: RateLimitRule;
}

export function createSandboxRouter(deps: SandboxRouterDeps): Router {
  const { sandboxService } = deps;
  const router = Router();
  // Sandbox is available to every role (OWNER | ADMIN | AGENT).
  router.use(deps.authenticate);

  const messageLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'sandbox-msg',
    rule: deps.messageRateLimit,
    key: (req) => getAuth(req).tenantId,
  });

  router.get('/conversations', async (req, res) => {
    res.json({ items: await sandboxService.list(getAuth(req).tenantId) });
  });

  router.post('/conversations', async (req, res) => {
    res.status(201).json(await sandboxService.create(getAuth(req)));
  });

  router.get('/conversations/:id/messages', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
    const query = CursorPaginationQuerySchema.parse(req.query);
    res.json(await sandboxService.listMessages(getAuth(req).tenantId, id, query));
  });

  router.post('/conversations/:id/messages', messageLimiter, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
    const input = SendSandboxMessageRequestSchema.parse(req.body);
    res.json(await sandboxService.sendMessage(getAuth(req), id, input, req.correlationId));
  });

  router.delete('/conversations/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
    await sandboxService.remove(getAuth(req).tenantId, id);
    res.status(204).end();
  });

  return router;
}
