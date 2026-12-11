import { AppError } from '@stratosfera/shared';
import { z } from 'zod';

/** Opaque keyset cursor over `(createdAt, id)`. */
export interface KeysetCursor {
  createdAt: Date;
  id: string;
}

const CursorPayloadSchema = z.object({ c: z.iso.datetime(), i: z.uuid() });

export function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify({ c: cursor.createdAt.toISOString(), i: cursor.id })).toString(
    'base64url',
  );
}

function invalidCursor(cause?: unknown): AppError {
  return new AppError('VALIDATION_ERROR', 'Invalid cursor', {
    fieldErrors: { cursor: ['Invalid or expired cursor'] },
    cause,
  });
}

export function decodeCursor(raw: string): KeysetCursor {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch (err: unknown) {
    throw invalidCursor(err);
  }
  const parsed = CursorPayloadSchema.safeParse(json);
  if (!parsed.success) throw invalidCursor(parsed.error);
  return { createdAt: new Date(parsed.data.c), id: parsed.data.i };
}
