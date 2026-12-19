import {
  ApplyTemplateRequestSchema,
  INDUSTRY_TEMPLATES,
  type IndustryTemplateListResponse,
  ListTemplatesQuerySchema,
  MANAGER_ROLES,
  TemplateSlugParamsSchema,
} from '@stratosfera/shared';
import { withTenantContext } from '@stratosfera/db';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { parseIdParams } from '../shared/params';
import {
  type TemplatesService,
  listTemplateSummaries,
  loadTenantCurrency,
} from './templates.service';

export interface TemplatesRouterDeps {
  authenticate: RequestHandler;
  templatesService: TemplatesService;
}

export function createTemplatesRouter(deps: TemplatesRouterDeps): Router {
  const router = Router();
  router.use(deps.authenticate);

  router.get('/', async (req, res) => {
    const auth = getAuth(req);
    const { locale } = ListTemplatesQuerySchema.parse(req.query);
    const currency = await withTenantContext(auth.tenantId, (tx) =>
      loadTenantCurrency(tx, auth.tenantId),
    );
    const body: IndustryTemplateListResponse = {
      items: listTemplateSummaries(locale, currency),
    };
    res.json(body);
  });

  router.post('/:slug/apply', requireRole(...MANAGER_ROLES), async (req, res) => {
    const auth = getAuth(req);
    const { slug } = parseIdParams(req.params, TemplateSlugParamsSchema, 'Template');
    const input = ApplyTemplateRequestSchema.parse(req.body);
    res.json(
      await deps.templatesService.apply(auth, INDUSTRY_TEMPLATES[slug], input, req.correlationId),
    );
  });

  return router;
}
