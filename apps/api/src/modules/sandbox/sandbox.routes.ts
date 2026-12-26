import {
  CursorPaginationQuerySchema,
  IdParamsSchema,
  SANDBOX_AUDIO_MAX_BYTES,
  SendSandboxMediaFieldsSchema,
  SendSandboxMessageRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { createKeyedGate } from '../../lib/keyed-gate';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireUploadedFile, singleFileUpload } from '../../middleware/multipart';
import { enforceTenantLimits, tenantRateLimit } from '../../middleware/rate-limit';
import { tenantSlot } from '../../middleware/tenant-slot';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import { type SandboxService, validateSandboxUpload } from './sandbox.service';

/** Of the 5 places (1 running, 4 waiting) that all workspaces share in this process. */
export const SANDBOX_MEDIA_PER_TENANT = 2;

export interface SandboxRouterDeps {
  authenticate: RequestHandler;
  sandboxService: SandboxService;
  rateLimiter: RateLimiter;
  messageRateLimit: RateLimitRule;
  mediaRateLimit: RateLimitRule;
  /** One counter; the plan decides which limit applies. */
  dayRateLimit: { trial: RateLimitRule; paid: RateLimitRule };
}

export function createSandboxRouter(deps: SandboxRouterDeps): Router {
  const { sandboxService } = deps;
  const router = Router();
  // Sandbox is available to every role (OWNER | ADMIN | AGENT).
  router.use(deps.authenticate);

  const messageLimiter = tenantRateLimit(deps.rateLimiter, [
    ['sandbox-msg', deps.messageRateLimit],
  ]);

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

  /** Running trial or active plan (402 otherwise), then the daily cap of that plan. */
  const planGate: RequestHandler = async (req, res, next) => {
    const status = await sandboxService.requireActivePlan(getAuth(req).tenantId);
    const rule = status === 'TRIALING' ? deps.dayRateLimit.trial : deps.dayRateLimit.paid;
    await enforceTenantLimits(req, res, deps.rateLimiter, [['sandbox-day', rule]]);
    next();
  };

  router.post('/conversations/:id/messages', messageLimiter, planGate, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
    const input = SendSandboxMessageRequestSchema.parse(req.body);
    res.json(await sandboxService.sendMessage(getAuth(req), id, input, req.correlationId));
  });

  const mediaLimiter = tenantRateLimit(deps.rateLimiter, [['sandbox-media', deps.mediaRateLimit]]);
  const mediaSlot = tenantSlot(createKeyedGate({ perKey: SANDBOX_MEDIA_PER_TENANT }));

  // Multipart: optional `text`, one `file` (image ≤ 5 MB or voice note ≤ 10 MB), optional `voiceReply`.
  // Every check runs before the file is read into memory.
  router.post(
    '/conversations/:id/media',
    messageLimiter,
    mediaLimiter,
    planGate,
    mediaSlot.acquire,
    singleFileUpload({
      field: 'file',
      maxBytes: SANDBOX_AUDIO_MAX_BYTES,
      tooLargeMessage: 'Files must be 10 MB or smaller (images 5 MB)',
    }),
    mediaSlot.run(async (req, res) => {
      const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
      const fields = SendSandboxMediaFieldsSchema.parse(req.body ?? {});
      const upload = validateSandboxUpload(requireUploadedFile(req.file));
      res.json(await sandboxService.sendMedia(getAuth(req), id, upload, fields, req.correlationId));
    }),
  );

  // Authenticated, tenant-scoped (RLS + explicit lookup) media download: no IDOR.
  router.get('/media/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Media');
    const media = await sandboxService.getMedia(getAuth(req).tenantId, id);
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

  router.delete('/conversations/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
    await sandboxService.remove(getAuth(req).tenantId, id);
    res.status(204).end();
  });

  return router;
}
