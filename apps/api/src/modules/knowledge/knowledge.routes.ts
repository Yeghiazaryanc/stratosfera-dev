import {
  AppError,
  CreateTextSourceRequestSchema,
  IdParamsSchema,
  ImportUrlRequestSchema,
  KbLineParamsSchema,
  KnowledgeSearchRequestSchema,
  ToggleKbLineRequestSchema,
  UpdateKbDocumentRequestSchema,
  ListKnowledgeSourcesQuerySchema,
  MANAGER_ROLES,
  PresignUploadRequestSchema,
} from '@stratosfera/shared';
import { type Request, type RequestHandler, Router } from 'express';
import type { Logger } from '../../lib/logger';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { LocalFsObjectStorage } from '../../lib/storage/local-fs-storage';
import { type ObjectStorage, ObjectTooLargeError } from '../../lib/storage/object-storage';
import { requireRole } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { clientGoneSignal } from '../shared/file-parse-errors';
import { parseIdParams } from '../shared/params';
import type { KnowledgeService } from './knowledge.service';

export interface KnowledgeRouterDeps {
  authenticate: RequestHandler;
  knowledgeService: KnowledgeService;
  storage: ObjectStorage;
  rateLimiter: RateLimiter;
  searchRateLimit: RateLimitRule;
  urlImportRateLimit: RateLimitRule;
  logger: Logger;
}

function mimeEssence(header: string | undefined): string | null {
  const essence = header?.split(';')[0]?.trim().toLowerCase();
  return essence === undefined || essence === '' ? null : essence;
}

/**
 * Dev / CI stand-in for an S3 presigned PUT. Authorised solely by the signed
 * token (like S3); the body is streamed to disk with a hard byte cutoff.
 */
function localUploadHandler(storage: LocalFsObjectStorage, logger: Logger): RequestHandler {
  return async (req: Request, res) => {
    const token = req.params.token;
    if (typeof token !== 'string') throw new AppError('NOT_FOUND', 'Route not found');
    const claims = storage.verifyUploadToken(token);

    if (mimeEssence(req.headers['content-type']) !== mimeEssence(claims.contentType)) {
      throw new AppError('VALIDATION_ERROR', 'Content-Type does not match the signed upload');
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > claims.maxBytes) {
      throw new AppError('PAYLOAD_TOO_LARGE', 'File exceeds the signed upload size');
    }
    try {
      await storage.writeFromStream(claims.key, claims.contentType, req, claims.maxBytes);
    } catch (err: unknown) {
      if (err instanceof ObjectTooLargeError) {
        throw new AppError('PAYLOAD_TOO_LARGE', 'File exceeds the signed upload size', {
          cause: err,
        });
      }
      if (req.destroyed || !req.complete) {
        logger.warn({ correlationId: req.correlationId }, 'local upload aborted by client');
        throw new AppError('VALIDATION_ERROR', 'Upload was interrupted', { cause: err });
      }
      throw err;
    }
    res.status(200).end();
  };
}

export function createKnowledgeRouter(deps: KnowledgeRouterDeps): Router {
  const { knowledgeService } = deps;
  const router = Router();

  if (deps.storage instanceof LocalFsObjectStorage) {
    router.put('/uploads/:token', localUploadHandler(deps.storage, deps.logger));
  }

  // Read access: OWNER | ADMIN | AGENT. Mutations: OWNER | ADMIN only.
  router.use(deps.authenticate);
  const managersOnly = requireRole(...MANAGER_ROLES);
  const searchLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'kb-search',
    rule: deps.searchRateLimit,
    key: (req) => getAuth(req).tenantId,
  });

  router.get('/sources', async (req, res) => {
    const query = ListKnowledgeSourcesQuerySchema.parse(req.query);
    res.json(await knowledgeService.list(getAuth(req).tenantId, query));
  });

  router.get('/sources/:id', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    res.json(await knowledgeService.get(getAuth(req).tenantId, id));
  });

  router.post('/sources/faq', managersOnly, async (req, res) => {
    const input = CreateTextSourceRequestSchema.parse(req.body);
    res
      .status(202)
      .json(await knowledgeService.createTextSource(getAuth(req), input, req.correlationId));
  });

  const urlImportLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'kb-url-import',
    rule: deps.urlImportRateLimit,
    key: (req) => getAuth(req).tenantId,
  });

  router.post('/url', managersOnly, urlImportLimiter, async (req, res) => {
    const input = ImportUrlRequestSchema.parse(req.body);
    const signal = clientGoneSignal(res);
    res
      .status(202)
      .json(await knowledgeService.importUrl(getAuth(req), input, req.correlationId, signal));
  });

  router.post('/sources/presign', managersOnly, async (req, res) => {
    const input = PresignUploadRequestSchema.parse(req.body);
    res
      .status(201)
      .json(await knowledgeService.presignUpload(getAuth(req), input, req.correlationId));
  });

  router.post('/sources/:id/confirm-upload', managersOnly, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    res.status(202).json(await knowledgeService.confirmUpload(getAuth(req), id, req.correlationId));
  });

  router.post('/sources/:id/reindex', managersOnly, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    res.status(202).json(await knowledgeService.reindex(getAuth(req), id, req.correlationId));
  });

  // Structured (template) documents: line-level editing + "What the AI reads" preview.
  router.get('/sources/:id/document', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    res.json(await knowledgeService.getDocument(getAuth(req).tenantId, id));
  });

  router.get('/sources/:id/preview', async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    res.json(await knowledgeService.preview(getAuth(req).tenantId, id));
  });

  router.put('/sources/:id/document', managersOnly, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    const input = UpdateKbDocumentRequestSchema.parse(req.body);
    res
      .status(202)
      .json(await knowledgeService.updateDocument(getAuth(req), id, input, req.correlationId));
  });

  router.patch('/sources/:id/lines/:lineId', managersOnly, async (req, res) => {
    const { id, lineId } = parseIdParams(req.params, KbLineParamsSchema, 'Knowledge line');
    const { enabled } = ToggleKbLineRequestSchema.parse(req.body);
    res
      .status(202)
      .json(
        await knowledgeService.toggleLine(getAuth(req), id, lineId, enabled, req.correlationId),
      );
  });

  router.delete('/sources/:id', managersOnly, async (req, res) => {
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Knowledge source');
    await knowledgeService.remove(getAuth(req), id, req.correlationId);
    res.status(204).end();
  });

  router.post('/search', searchLimiter, async (req, res) => {
    const input = KnowledgeSearchRequestSchema.parse(req.body);
    res.json(await knowledgeService.search(getAuth(req).tenantId, input.query, input.topN));
  });

  return router;
}
