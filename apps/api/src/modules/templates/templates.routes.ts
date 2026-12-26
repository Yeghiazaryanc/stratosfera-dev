import {
  AppError,
  ApplyTemplateRequestSchema,
  MANAGER_ROLES,
  TemplateCatalogQuerySchema,
  TemplateKeyParamsSchema,
  resolveIndustryKey,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { tenantRateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import type { TemplatesService } from './templates.service';

export interface TemplatesRouterDeps {
  authenticate: RequestHandler;
  templatesService: TemplatesService;
  rateLimiter: RateLimiter;
  applyRateLimit: RateLimitRule;
}

export function createTemplatesRouter(deps: TemplatesRouterDeps): Router {
  const router = Router();
  router.use(deps.authenticate);

  /** 7 categories → 15 sub-templates, in ONE content language. */
  router.get('/catalog', async (req, res) => {
    const { locale } = TemplateCatalogQuerySchema.parse(req.query);
    res.json(await deps.templatesService.catalog(getAuth(req).tenantId, locale));
  });

  /** `:key` is a catalog key (`dental`) or a legacy v1 slug (`dental-clinic`). */
  const applyLimiter = tenantRateLimit(deps.rateLimiter, [['template-apply', deps.applyRateLimit]]);
  router.post('/:key/apply', requireRole(...MANAGER_ROLES), applyLimiter, async (req, res) => {
    const { key } = parseIdParams(req.params, TemplateKeyParamsSchema, 'Template');
    const industryKey = resolveIndustryKey(key);
    if (industryKey === null) throw new AppError('NOT_FOUND', 'Template not found');
    const input = ApplyTemplateRequestSchema.parse(req.body);
    res.json(
      await deps.templatesService.apply(getAuth(req), industryKey, input, req.correlationId),
    );
  });

  return router;
}
