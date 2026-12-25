import { type ErrorCode, ErrorResponseSchema, type FieldErrors } from '@stratosfera/shared';
import type { z } from 'zod';

export type ClientErrorCode = ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  readonly fieldErrors: FieldErrors | undefined;
  readonly correlationId: string | undefined;

  constructor(init: {
    status: number;
    code: ClientErrorCode;
    message: string;
    fieldErrors?: FieldErrors | undefined;
    correlationId?: string | undefined;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.fieldErrors = init.fieldErrors;
    this.correlationId = init.correlationId;
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

/** Paths that must never trigger an automatic refresh (would recurse or mask errors). */
const NO_REFRESH_PATHS = new Set([
  '/api/v1/auth/refresh',
  '/api/v1/auth/login',
  '/api/v1/auth/register',
  '/api/v1/auth/logout',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
]);

let sessionExpiredHandler: (() => void) | null = null;

/** Registered once by <Providers>: clears caches and routes to /login. */
export function setSessionExpiredHandler(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

/**
 * Single-flight refresh: every concurrent 401 awaits the SAME in-flight
 * request. Without this, parallel queries would each present the same refresh
 * token and the server's reuse detection would revoke the whole session.
 */
let refreshPromise: Promise<boolean> | null = null;

function networkError(): ApiError {
  return new ApiError({
    status: 0,
    code: 'NETWORK_ERROR',
    message: 'Cannot reach the server. Check your connection and try again.',
  });
}

const REFRESH_LOCK = 'stratosfera-session-refresh';
export const REFRESH_TIMEOUT_MS = 15_000;

/**
 * Resolves `true` when the session was rotated, `false` only when the server
 * answered 401 (session truly expired). Anything else (offline, timeout, 429,
 * 5xx) rejects, so callers never mistake an outage for "logged out".
 */
async function performRefresh(): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-correlation-id': crypto.randomUUID() },
      // Created here, inside the cross-tab lock: a hung request must end and
      // release the lock, or no tab could refresh again.
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
  } catch {
    throw networkError();
  }
  if (res.ok) return true;
  if (res.status === 401) return false;
  throw await toApiError(res);
}

/**
 * One refresh at a time across all tabs, which share the refresh cookie. Where
 * Web Locks are missing, the server's grace window covers parallel refreshes.
 */
async function performExclusiveRefresh(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return performRefresh();
  return navigator.locks.request(REFRESH_LOCK, performRefresh);
}

function refreshSession(): Promise<boolean> {
  refreshPromise ??= performExclusiveRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Multipart body (the browser sets the boundary `content-type` itself). */
  form?: FormData;
  signal?: AbortSignal | undefined;
  /**
   * Public-page probe (landing, legal): a 401 is an expected answer, so skip
   * the refresh attempt and never fire the global session-expired redirect.
   */
  publicRequest?: boolean;
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { 'x-correlation-id': crypto.randomUUID() };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const body: BodyInit | undefined =
    options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  try {
    return await fetch(path, {
      method: options.method ?? 'GET',
      credentials: 'same-origin',
      headers,
      ...(body !== undefined && { body }),
      ...(options.signal !== undefined && { signal: options.signal }),
    });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw networkError();
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  const correlationId = res.headers.get('x-correlation-id') ?? undefined;
  let json: unknown = null;
  if (res.headers.get('content-type')?.includes('application/json') === true) {
    json = await res.json().catch((): null => null);
  }
  const parsed = ErrorResponseSchema.safeParse(json);
  if (parsed.success) {
    return new ApiError({
      status: res.status,
      code: parsed.data.error.code,
      message: parsed.data.error.message,
      fieldErrors: parsed.data.error.fieldErrors,
      correlationId: parsed.data.error.correlationId,
    });
  }
  return new ApiError({
    status: res.status,
    code: res.status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_RESPONSE',
    message: `Unexpected server response (${String(res.status)})`,
    correlationId,
  });
}

async function request(path: string, options: RequestOptions): Promise<Response> {
  let res = await send(path, options);
  if (res.status === 401 && options.publicRequest !== true && !NO_REFRESH_PATHS.has(path)) {
    const refreshed = await refreshSession();
    if (refreshed) {
      res = await send(path, options);
    }
    if (res.status === 401) {
      sessionExpiredHandler?.();
    }
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

/** JSON request whose success body is validated against `schema`. */
export async function apiJson<S extends z.ZodType>(
  path: string,
  schema: S,
  options: RequestOptions = {},
): Promise<z.output<S>> {
  const res = await request(path, options);
  const invalidResponse = () =>
    new ApiError({
      status: res.status,
      code: 'INVALID_RESPONSE',
      message: 'The server returned an unexpected response.',
      correlationId: res.headers.get('x-correlation-id') ?? undefined,
    });
  let json: unknown;
  try {
    json = await res.json();
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw invalidResponse();
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw invalidResponse();
  return parsed.data;
}

/** Multipart POST (file uploads) whose success body is validated against `schema`. */
export function apiForm<S extends z.ZodType>(
  path: string,
  form: FormData,
  schema: S,
  options: Omit<RequestOptions, 'body' | 'form' | 'method'> = {},
): Promise<z.output<S>> {
  return apiJson(path, schema, { ...options, method: 'POST', form });
}

/** Request with no response body (204). */
export async function apiVoid(path: string, options: RequestOptions = {}): Promise<void> {
  await request(path, options);
}

export function errorMessage(err: unknown): string {
  if (isApiError(err)) return err.message;
  return 'Something went wrong. Please try again.';
}
