import { withTenantContext } from '@stratosfera/db';
import {
  CreateServiceRequestSchema,
  IdParamsSchema,
  ListServicesQuerySchema,
  MANAGER_ROLES,
  SERVICES_IMPORT_MAX_BYTES,
  ServiceImportFieldsSchema,
  type SupportedCurrency,
  SupportedCurrencySchema,
  UpdateServiceRequestSchema,
} from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { FileParser } from '../../lib/file-parsing/parser-process';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { requireUploadedFile, singleFileUpload } from '../../middleware/multipart';
import { rateLimit } from '../../middleware/rate-limit';
import type { TenantSlot } from '../../middleware/tenant-slot';
import { getAuth } from '../auth/auth-context';
import { toServiceDto } from '../shared/dto';
import { clientGoneSignal } from '../shared/file-parse-errors';
import { parseIdParams } from '../shared/params';
import { importServices, parseServiceRows, parseServicesFile } from './services-import';
import { createService, deactivateService, listServices, updateService } from './services.service';

export interface ServicesRouterDeps {
  authenticate: RequestHandler;
  rateLimiter: RateLimiter;
  importRateLimit: RateLimitRule;
  /** Shared with the website import: both use the same file parser. */
  importSlot: TenantSlot;
  fileParser: FileParser;
}

export function createServicesRouter(deps: ServicesRouterDeps): Router {
  const router = Router();
  router.use(deps.authenticate);
  const managersOnly = requireRole(...MANAGER_ROLES);
  const importLimiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'services-import',
    rule: deps.importRateLimit,
    key: (req) => getAuth(req).tenantId,
  });

  /**
   * Bulk `.csv` / `.xlsx` import. Parsing + row validation happen before any
   * TX; the catalog write is one atomic, advisory-locked TX.
   */
  router.post(
    '/import',
    managersOnly,
    importLimiter,
    deps.importSlot.acquire,
    singleFileUpload({
      field: 'file',
      maxBytes: SERVICES_IMPORT_MAX_BYTES,
      tooLargeMessage: 'The file must be 2 MB or smaller',
    }),
    deps.importSlot.run(async (req, res) => {
      const auth = getAuth(req);
      const fields = ServiceImportFieldsSchema.parse({ ...req.query, ...req.body });
      const file = requireUploadedFile(req.file);
      const table = await parseServicesFile(deps.fileParser, file.buffer, {
        correlationId: req.correlationId,
        signal: clientGoneSignal(res),
      });
      const tenant = await withTenantContext(auth.tenantId, (tx) =>
        tx.tenant.findUniqueOrThrow({ where: { id: auth.tenantId }, select: { currency: true } }),
      );
      const parsedCurrency = SupportedCurrencySchema.safeParse(tenant.currency);
      const defaultCurrency: SupportedCurrency = parsedCurrency.success
        ? parsedCurrency.data
        : 'AMD';
      const { rows } = parseServiceRows(table, defaultCurrency);
      const result = await withTenantContext(auth.tenantId, (tx) =>
        importServices(tx, auth, rows, fields.mode, req.correlationId),
      );
      res.json(result);
    }),
  );

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const query = ListServicesQuerySchema.parse(req.query);
    res.json(await withTenantContext(tenantId, (tx) => listServices(tx, query)));
  });

  router.post('/', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const input = CreateServiceRequestSchema.parse(req.body);
    const row = await withTenantContext(auth.tenantId, (tx) =>
      createService(tx, auth, input, req.correlationId),
    );
    res.status(201).json(toServiceDto(row));
  });

  router.patch('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Service');
    const patch = UpdateServiceRequestSchema.parse(req.body);
    const row = await withTenantContext(auth.tenantId, (tx) =>
      updateService(tx, auth, id, patch, req.correlationId),
    );
    res.json(toServiceDto(row));
  });

  router.delete('/:id', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { id } = parseIdParams(req.params, IdParamsSchema, 'Service');
    const row = await withTenantContext(auth.tenantId, (tx) =>
      deactivateService(tx, auth, id, req.correlationId),
    );
    res.json(toServiceDto(row));
  });

  return router;
}
