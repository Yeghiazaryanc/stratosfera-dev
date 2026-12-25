import { stdSerializers } from 'pino';

/** Raw payloads and credentials that libraries attach to errors (`err.body`, `err.headers`, …). */
const DROPPED_KEYS: ReadonlySet<string> = new Set([
  'body',
  'rawbody',
  // ioredis `err.command.args`: BullMQ passes the whole job payload there.
  'args',
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'paddle-signature',
  'x-hub-signature-256',
]);
const MAX_DEPTH = 5;
const TRUNCATED = '[Truncated]';
const STACK_FRAME = /^\s+at .*:\d+:\d+\)?$/u;

export const SYNTAX_ERROR_MESSAGE = 'Malformed input (details removed)';

/**
 * V8 quotes the input in JSON `SyntaxError` messages (and so in the stack):
 * `Unexpected token … "password":hunt"... is not valid JSON`. Pino also joins
 * cause messages, so one anywhere in the chain taints the whole error.
 */
export function hasSyntaxError(err: unknown, depth = 0): boolean {
  if (!(err instanceof Error) || depth > MAX_DEPTH) return false;
  if (err instanceof SyntaxError || err.name === 'SyntaxError') return true;
  if (err instanceof AggregateError && err.errors.some((e) => hasSyntaxError(e, depth + 1))) {
    return true;
  }
  return hasSyntaxError(err.cause, depth + 1);
}

/** Copy of `value` without dropped keys; never mutates or shares the original. */
function scrub(value: unknown, depth: number): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (value instanceof Error) return serializeError(value, depth);
  if (depth > MAX_DEPTH) return TRUNCATED;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return '[Binary]';
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1));
  if ('toJSON' in value && typeof value.toJSON === 'function') {
    const json: unknown = Reflect.apply(value.toJSON, value, []);
    return scrub(json, depth + 1);
  }
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!DROPPED_KEYS.has(key.toLowerCase())) copy[key] = scrub(item, depth + 1);
  }
  return copy;
}

/** Pino's standard `err` output minus raw bodies, credentials and quoted input. */
export function serializeError(err: unknown, depth = 0): unknown {
  if (!(err instanceof Error)) return scrub(err, depth);
  if (depth > MAX_DEPTH) return TRUNCATED;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stdSerializers.err(err))) {
    if (key === 'aggregateErrors' || DROPPED_KEYS.has(key.toLowerCase())) continue;
    // Nested errors: start from the original, not pino's already-joined copy.
    const original: unknown = Reflect.get(err, key);
    out[key] = scrub(original instanceof Error ? original : value, depth + 1);
  }
  if (err instanceof AggregateError) {
    out.aggregateErrors = err.errors.map((e) => serializeError(e, depth + 1));
  }
  if (hasSyntaxError(err)) {
    const own = err instanceof SyntaxError || err.name === 'SyntaxError';
    const message = own ? SYNTAX_ERROR_MESSAGE : err.message;
    const frames = (err.stack ?? '').split('\n').filter((line) => STACK_FRAME.test(line));
    out.message = message;
    out.stack = [`${err.name}: ${message}`, ...frames].join('\n');
  }
  return out;
}
