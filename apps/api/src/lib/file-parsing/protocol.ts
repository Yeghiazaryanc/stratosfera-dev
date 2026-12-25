import { z } from 'zod';

/** Messages between the API / worker and the parser child process. */

const BytesSchema = z.custom<Uint8Array>((value) => value instanceof Uint8Array);

export const ParseRequestSchema = z.discriminatedUnion('task', [
  /** Knowledge file → sanitized text. */
  z.object({
    task: z.literal('knowledge'),
    kind: z.enum(['pdf', 'docx', 'text', 'csv', 'xlsx']),
    bytes: BytesSchema,
  }),
  /** Spreadsheet → rows (services import). */
  z.object({
    task: z.literal('table'),
    kind: z.enum(['csv', 'xlsx']),
    maxRows: z.number().int().positive(),
    bytes: BytesSchema,
  }),
  /** Fetched web page → text. */
  z.object({ task: z.literal('html'), contentType: z.string().max(200), body: z.string() }),
]);
export type ParseRequest = z.infer<typeof ParseRequestSchema>;
export type ParseTask = ParseRequest['task'];

export const ParseResultSchema = z.discriminatedUnion('task', [
  z.object({
    task: z.literal('knowledge'),
    text: z.string(),
    hiddenLines: z.number().int().nonnegative(),
  }),
  z.object({
    task: z.literal('table'),
    headers: z.array(z.string()),
    rows: z.array(z.array(z.string())),
  }),
  z.object({
    task: z.literal('html'),
    title: z.string().nullable(),
    description: z.string().nullable(),
    text: z.string(),
  }),
]);
export type ParseResult = z.infer<typeof ParseResultSchema>;

/** Failures the child can name itself. Parser messages stay inside the child. */
export const ParseFailureCodeSchema = z.enum([
  'TYPE_MISMATCH',
  'INVALID_FILE',
  'EMPTY',
  'TOO_MANY_ROWS',
  'TOO_COMPLEX',
]);
export type ParseFailureCode = z.infer<typeof ParseFailureCodeSchema>;

export const ChildMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('started'), oomScoreRaised: z.boolean() }),
  z.object({ type: z.literal('result'), result: ParseResultSchema }),
  z.object({
    type: z.literal('failure'),
    code: ParseFailureCodeSchema,
    /** Error class only (diagnostics), never its message. */
    errorName: z.string().regex(/^\w{1,60}$/u),
  }),
]);
export type ChildMessage = z.infer<typeof ChildMessageSchema>;

/** `argv` of the child: limits its watchdog enforces, and the process it belongs to. */
export const ChildArgsSchema = z.tuple([
  z.coerce.number().int().positive(),
  z.coerce.number().int().positive(),
  z.coerce.number().int().positive(),
]);
