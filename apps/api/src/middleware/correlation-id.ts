import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { z } from 'zod';

export const CORRELATION_ID_HEADER = 'x-correlation-id';

/** Accept only short, log-safe IDs from clients; otherwise mint our own. */
export const CorrelationIdSchema = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._-]+$/);

export function resolveCorrelationId(headerValue: string | undefined): string {
  const parsed = CorrelationIdSchema.safeParse(headerValue);
  return parsed.success ? parsed.data : randomUUID();
}

export const correlationIdMiddleware: RequestHandler = (req, res, next) => {
  const correlationId = resolveCorrelationId(req.get(CORRELATION_ID_HEADER));
  req.correlationId = correlationId;
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  next();
};
