import {
  AppError,
  type ErrorCode,
  type ErrorResponse,
  type FieldErrors,
  toFieldErrors,
} from '@stratosfera/shared';
import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { ZodError } from 'zod';
import type { Logger } from '../lib/logger';
import { redactUrl } from './request-logger';

interface MappedError {
  status: number;
  code: ErrorCode;
  message: string;
  fieldErrors?: FieldErrors;
}

/** Body-parser & http-errors expose a numeric `status` and `expose` flag. */
function isExposedHttpError(err: unknown): err is { status: number; message: string } {
  if (typeof err !== 'object' || err === null) return false;
  const status: unknown = Reflect.get(err, 'status');
  const expose: unknown = Reflect.get(err, 'expose');
  return typeof status === 'number' && status >= 400 && status < 500 && expose === true;
}

export function mapError(err: unknown): MappedError {
  if (err instanceof AppError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      ...(err.fieldErrors !== undefined && { fieldErrors: err.fieldErrors }),
    };
  }
  if (err instanceof ZodError) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      fieldErrors: toFieldErrors(err),
    };
  }
  if (isExposedHttpError(err)) {
    return { status: err.status, code: 'VALIDATION_ERROR', message: 'Malformed request' };
  }
  // Unknown / Prisma / Postgres errors: never leak internals to clients.
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' };
}

/**
 * Body-parser errors carry the raw body (`err.body`) and quote it in their
 * message and stack, so only metadata about them is ever logged.
 */
function errorLogFields(err: unknown, req: Request): Record<string, unknown> {
  if (err instanceof AppError || err instanceof ZodError || !isExposedHttpError(err)) {
    return { err };
  }
  const type: unknown = Reflect.get(err, 'type');
  return {
    statusCode: err.status,
    type: typeof type === 'string' ? type : 'http_error',
    method: req.method,
    path: redactUrl(req.originalUrl).split('?')[0],
  };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ErrorResponse = {
    error: {
      code: 'NOT_FOUND',
      message: 'Route not found',
      correlationId: req.correlationId,
    },
  };
  res.status(404).json(body);
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const mapped = mapError(err);
    const logContext = {
      ...errorLogFields(err, req),
      correlationId: req.correlationId,
      status: mapped.status,
    };
    if (mapped.status >= 500) {
      logger.error(logContext, 'request failed');
    } else {
      logger.warn(logContext, 'request rejected');
    }
    const body: ErrorResponse = {
      error: {
        code: mapped.code,
        message: mapped.message,
        ...(mapped.fieldErrors !== undefined && { fieldErrors: mapped.fieldErrors }),
        correlationId: req.correlationId,
      },
    };
    res.status(mapped.status).json(body);
  };
}
