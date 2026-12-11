import { AppError } from '@stratosfera/shared';
import type { RequestHandler } from 'express';
import multer, { MulterError } from 'multer';

export interface SingleFileUploadOptions {
  /** Multipart field carrying the file. */
  field: string;
  /** Hard byte ceiling enforced while streaming into memory. */
  maxBytes: number;
  /** User-facing size message (e.g. "File must be 2 MB or smaller"). */
  tooLargeMessage: string;
}

/**
 * Maps every multer / busboy failure onto the unified error envelope:
 * size limits → 413, every other malformed upload → 400. Never a 500.
 */
export function mapMultipartError(err: unknown, tooLargeMessage: string): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof MulterError) {
    switch (err.code) {
      case 'LIMIT_FILE_SIZE':
        return new AppError('PAYLOAD_TOO_LARGE', tooLargeMessage, { cause: err });
      case 'LIMIT_UNEXPECTED_FILE':
      case 'LIMIT_FILE_COUNT':
        return new AppError('VALIDATION_ERROR', 'Attach exactly one file in the expected field', {
          cause: err,
        });
      case 'LIMIT_FIELD_KEY':
      case 'LIMIT_FIELD_VALUE':
      case 'LIMIT_FIELD_COUNT':
      case 'LIMIT_PART_COUNT':
        return new AppError('VALIDATION_ERROR', 'Too many or too large form fields', {
          cause: err,
        });
      default:
        return new AppError('VALIDATION_ERROR', 'Malformed upload', { cause: err });
    }
  }
  // busboy parse errors ("Unexpected end of form", "Malformed part header", …).
  return new AppError('VALIDATION_ERROR', 'Malformed upload', { cause: err });
}

/**
 * Single-file multipart parser (memory storage; files are small and capped).
 * The file lands in `req.file`; text fields in `req.body` (validate with Zod).
 */
export function singleFileUpload(options: SingleFileUploadOptions): RequestHandler {
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: options.maxBytes,
      files: 1,
      fields: 10,
      fieldNameSize: 64,
      fieldSize: 16 * 1024,
      parts: 12,
    },
  }).single(options.field);

  return (req, res, next) => {
    handler(req, res, (err: unknown) => {
      if (err === undefined || err === null) {
        next();
        return;
      }
      next(mapMultipartError(err, options.tooLargeMessage));
    });
  };
}

/** The uploaded file, or a 400 when the request carried none. */
export function requireUploadedFile(file: Express.Multer.File | undefined): Express.Multer.File {
  if (file === undefined || file.size === 0) {
    throw new AppError('VALIDATION_ERROR', 'Attach a file', {
      fieldErrors: { file: ['Attach a file'] },
    });
  }
  return file;
}
