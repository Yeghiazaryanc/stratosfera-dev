import {
  CursorPaginationQuerySchema,
  IdParamsSchema,
  SANDBOX_AUDIO_MAX_BYTES,
  SendSandboxMediaFieldsSchema,
  SendSandboxMessageRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireUploadedFile, singleFileUpload } from '../../middleware/multipart';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import { type SandboxService, validateSandboxUpload } from './sandbox.service';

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

  // Multipart: optional `text`, one `file` (image ≤ 5 MB or voice note ≤ 10 MB), optional `voiceReply`.
  router.post(
    '/conversations/:id/media',
    messageLimiter,
    singleFileUpload({
      field: 'file',
      maxBytes: SANDBOX_AUDIO_MAX_BYTES,
      tooLargeMessage: 'Files must be 10 MB or smaller (images 5 MB)',
    }),
    async (req, res) => {
      const { id } = parseIdParams(req.params, IdParamsSchema, 'Sandbox conversation');
      const fields = SendSandboxMediaFieldsSchema.parse(req.body ?? {});
      const upload = validateSandboxUpload(requireUploadedFile(req.file));
      res.json(await sandboxService.sendMedia(getAuth(req), id, upload, fields, req.correlationId));
    },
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
