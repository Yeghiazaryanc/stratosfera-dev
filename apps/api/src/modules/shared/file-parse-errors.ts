import { AppError } from '@stratosfera/shared';
import type { Response } from 'express';
import { FileParseError, type FileParseErrorCode } from '../../lib/file-parsing/parser-process';

/** Client-safe error for a failed parse; anything else passes through unchanged. */
export function toParseAppError(
  err: unknown,
  field: string,
  messageFor: (code: FileParseErrorCode) => string,
): unknown {
  if (!(err instanceof FileParseError)) return err;
  if (err.code === 'ABORTED') {
    return new AppError('VALIDATION_ERROR', 'Request was interrupted', { cause: err });
  }
  if (err.transient) {
    return new AppError('SERVICE_UNAVAILABLE', 'File processing is busy. Please retry.', {
      cause: err,
    });
  }
  const message = messageFor(err.code);
  return new AppError('VALIDATION_ERROR', message, {
    fieldErrors: { [field]: [message] },
    cause: err,
  });
}

/**
 * Aborts once the client is gone, so its file is never parsed for nothing.
 * Listens on `res`: `req` also closes as soon as a normal body has been read.
 */
export function clientGoneSignal(res: Response): AbortSignal {
  const controller = new AbortController();
  if (res.closed) controller.abort();
  res.once('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}
