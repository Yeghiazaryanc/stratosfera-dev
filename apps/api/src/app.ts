import express, { type Express } from 'express';
import type { Logger } from './lib/logger';
import { correlationIdMiddleware } from './middleware/correlation-id';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { requestLoggerMiddleware } from './middleware/request-logger';
import { createHealthRouter, type HealthChecks } from './routes/health';

export interface AppDeps {
  logger: Logger;
  checks: HealthChecks;
  readinessTimeoutMs?: number;
}

/** Express app factory: no I/O, no listen — fully testable with injected deps. */
export function createApp({ logger, checks, readinessTimeoutMs }: AppDeps): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.use(correlationIdMiddleware);
  app.use(requestLoggerMiddleware(logger));
  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/health',
    createHealthRouter({
      checks,
      ...(readinessTimeoutMs !== undefined && { timeoutMs: readinessTimeoutMs }),
      onCheckFailure: ({ component, error }, correlationId) => {
        logger.warn({ component, err: error, correlationId }, 'readiness check failed');
      },
    }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler(logger));

  return app;
}
