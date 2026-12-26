import {
  ALL_ROLES,
  IdParamsSchema,
  InboxListQuerySchema,
  InboxMessagesQuerySchema,
  SendAgentMessageRequestSchema,
  SetConversationModeRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { InboxService } from './inbox.service';
import type { SseBroker } from './sse-broker';

export interface InboxRouterDeps {
  authenticate: RequestHandler;
  inboxService: InboxService;
  sseBroker: SseBroker;
  rateLimiter: RateLimiter;
  sendRateLimit: RateLimitRule;
}

/** Live Inbox: every member role (OWNER | ADMIN | AGENT); RLS + explicit non-sandbox scope. */
export function createInboxRouter(deps: InboxRouterDeps): Router {
  const { inboxService } = deps;
  const router = Router();
  router.use(deps.authenticate, requireRole(...ALL_ROLES));

  const sendLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'inbox-send',
    rule: deps.sendRateLimit,
    key: (req) => getAuth(req).tenantId,
  });

  router.get('/stream', (req, res) => {
    deps.sseBroker.attach(req, res, getAuth(req));
  });

  router.get('/summary', async (req, res) => {
    res.json(await inboxService.summary(getAuth(req).tenantId));
  });

  router.get('/conversations', async (req, res) => {
    const query = InboxListQuerySchema.parse(req.query);
    res.json(await inboxService.list(getAuth(req).tenantId, query));
  });

  router.get('/conversations/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Conversation');
    res.json(await inboxService.getConversation(getAuth(req).tenantId, id));
  });

  router.get('/conversations/:id/messages', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Conversation');
    const query = InboxMessagesQuerySchema.parse(req.query);
    res.json(await inboxService.listMessages(getAuth(req).tenantId, id, query));
  });

  router.post('/conversations/:id/read', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Conversation');
    await inboxService.markRead(getAuth(req).tenantId, id);
    res.status(204).end();
  });

  router.patch('/conversations/:id/mode', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Conversation');
    const { mode } = SetConversationModeRequestSchema.parse(req.body);
    res.json(await inboxService.setMode(getAuth(req), id, mode, req.correlationId));
  });

  router.post('/conversations/:id/messages', sendLimiter, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Conversation');
    const input = SendAgentMessageRequestSchema.parse(req.body);
    const { created, response } = await inboxService.sendAgentMessage(
      getAuth(req),
      id,
      input,
      req.correlationId,
    );
    res.status(created ? 201 : 200).json(response);
  });

  // Authenticated, tenant-scoped media download: no IDOR.
  router.get('/media/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Media');
    const media = await inboxService.getMedia(getAuth(req).tenantId, id);
    res
      .status(200)
      .set({
        'Content-Type': media.mimeType,
        'Content-Length': String(media.body.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': 'inline',
      })
      .end(media.body);
  });

  return router;
}
