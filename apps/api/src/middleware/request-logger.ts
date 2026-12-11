import type { RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../lib/logger';
import { CORRELATION_ID_HEADER } from './correlation-id';

export function requestLoggerMiddleware(logger: Logger): RequestHandler {
  return pinoHttp({
    logger,
    // correlationIdMiddleware runs first and sets the response header.
    genReqId: (_req, res) => {
      const id = res.getHeader(CORRELATION_ID_HEADER);
      if (typeof id !== 'string') {
        throw new Error(
          'correlationIdMiddleware must be registered before requestLoggerMiddleware',
        );
      }
      return id;
    },
    customProps: (req) => ({ correlationId: req.id }),
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    autoLogging: {
      ignore: (req) => req.url === '/health/live',
    },
  });
}
