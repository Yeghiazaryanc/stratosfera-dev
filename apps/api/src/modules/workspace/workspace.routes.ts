import { withTenantContext } from '@stratosfera/db';
import { AppError, MANAGER_ROLES, UpdateWorkspaceRequestSchema } from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { changedKeys, writeAudit } from '../shared/audit';
import { toWorkspaceDto } from '../shared/dto';

export function createWorkspaceRouter(authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate);

  router.get('/', async (req, res) => {
    const { tenantId } = getAuth(req);
    const tenant = await withTenantContext(tenantId, (tx) =>
      tx.tenant.findUnique({ where: { id: tenantId } }),
    );
    if (tenant === null) throw new AppError('NOT_FOUND', 'Workspace not found');
    res.json(toWorkspaceDto(tenant));
  });

  router.patch('/', requireRole(...MANAGER_ROLES), async (req, res) => {
    const auth = getAuth(req);
    const patch = UpdateWorkspaceRequestSchema.parse(req.body);
    const tenant = await withTenantContext(auth.tenantId, async (tx) => {
      const updated = await tx.tenant.update({
        where: { id: auth.tenantId },
        data: {
          ...(patch.name !== undefined && { name: patch.name }),
          ...(patch.timezone !== undefined && { timezone: patch.timezone }),
          ...(patch.currency !== undefined && { currency: patch.currency }),
          ...(patch.defaultLanguage !== undefined && { defaultLanguage: patch.defaultLanguage }),
          ...(patch.weeklyWinEnabled !== undefined && {
            weeklyWinEnabled: patch.weeklyWinEnabled,
          }),
        },
      });
      await writeAudit(tx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'workspace.updated',
        resourceType: 'tenant',
        resourceId: auth.tenantId,
        metadata: { changed: changedKeys(patch) },
        correlationId: req.correlationId,
      });
      return updated;
    });
    res.json(toWorkspaceDto(tenant));
  });

  return router;
}
