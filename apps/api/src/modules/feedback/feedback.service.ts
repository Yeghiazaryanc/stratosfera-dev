import { withTenantContext } from '@stratosfera/db';
import { AppError, type FeedbackRequest } from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { AuthContext } from '../auth/auth-context';
import { feedbackEmail } from '../notifications/email-messages';
import { EmailDeliveryError, type EmailProvider } from '../notifications/email-provider';
import { writeAudit } from '../shared/audit';

/** Used only when `FEEDBACK_TO_EMAIL` is unset (dev / mock); production warns at startup. */
export const FEEDBACK_FALLBACK_EMAIL = 'feedback@stratosfera.io';

export interface FeedbackServiceDeps {
  emailProvider: EmailProvider;
  /** `FEEDBACK_TO_EMAIL`; `null` → the fallback product inbox. */
  toEmail: string | null;
  logger: Logger;
}

export function createFeedbackService(deps: FeedbackServiceDeps) {
  const to = deps.toEmail ?? FEEDBACK_FALLBACK_EMAIL;

  return {
    async submit(auth: AuthContext, body: FeedbackRequest, correlationId: string): Promise<void> {
      const { tenantId, userId } = auth;
      // Short TX: context for the email only.
      const ctx = await withTenantContext(tenantId, async (tx) => {
        const tenant = await tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { name: true },
        });
        const user = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { fullName: true, email: true },
        });
        return { businessName: tenant.name, userName: user.fullName, userEmail: user.email };
      });

      const page = body.page === undefined || body.page === '' ? null : body.page;
      const email = feedbackEmail({
        ...ctx,
        tenantId,
        role: auth.role,
        page,
        message: body.message,
      });
      // Strictly outside any transaction.
      try {
        await deps.emailProvider.send({ to, ...email });
      } catch (err: unknown) {
        if (!(err instanceof EmailDeliveryError)) throw err;
        deps.logger.warn(
          { tenantId, correlationId, err: { code: err.code, status: err.status } },
          'feedback email failed',
        );
        throw new AppError('SERVICE_UNAVAILABLE', 'Feedback could not be sent, please try again', {
          cause: err,
        });
      }
      if (deps.toEmail === null) {
        deps.logger.info(
          { tenantId, correlationId, provider: deps.emailProvider.mode },
          'feedback delivered to the fallback inbox (FEEDBACK_TO_EMAIL unset)',
        );
      }

      // The message text itself is never logged or audited.
      await withTenantContext(tenantId, (tx) =>
        writeAudit(tx, {
          tenantId,
          actorUserId: userId,
          action: 'feedback.submitted',
          resourceType: 'feedback',
          metadata: { length: body.message.length, page },
          correlationId,
        }),
      );
    },
  };
}

export type FeedbackService = ReturnType<typeof createFeedbackService>;
