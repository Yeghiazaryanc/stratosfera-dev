import { type ChildProcess, fork } from 'node:child_process';
import os from 'node:os';
import type { Logger } from '../logger';
import { PARSER_HEAP_MB, PARSER_MAX_RSS_BYTES, PARSER_SEMI_SPACE_MB } from './limits';
import {
  type ChildMessage,
  ChildMessageSchema,
  type ParseFailureCode,
  type ParseRequest,
  type ParseResult,
} from './protocol';

export type FileParseErrorCode =
  | ParseFailureCode
  /** The file made the parser hang, run out of memory or crash. */
  | 'TIMEOUT'
  | 'MEMORY'
  | 'CRASH'
  /** Nothing wrong with the file. */
  | 'BUSY'
  | 'ABORTED'
  | 'SHUTDOWN'
  | 'START_FAILED';

const TRANSIENT_CODES: ReadonlySet<FileParseErrorCode> = new Set([
  'BUSY',
  'ABORTED',
  'SHUTDOWN',
  'START_FAILED',
]);

/** Carries a code only: parser messages can quote the customer's document. */
export class FileParseError extends Error {
  readonly code: FileParseErrorCode;

  constructor(code: FileParseErrorCode, options?: { cause?: unknown }) {
    super(`File parsing failed: ${code}`, options);
    this.name = 'FileParseError';
    this.code = code;
  }

  /** The same file may succeed later. */
  get transient(): boolean {
    return TRANSIENT_CODES.has(this.code);
  }
}

export interface ParseOptions {
  deadlineMs: number;
  correlationId: string;
  /** Aborts a waiting or running parse (e.g. the client disconnected). */
  signal?: AbortSignal;
}

export interface FileParser {
  parse<T extends ParseRequest>(
    request: T,
    options: ParseOptions,
  ): Promise<Extract<ParseResult, { task: T['task'] }>>;
  /** Kills the running parse and rejects waiting ones; later calls fail with `SHUTDOWN`. */
  shutdown(): void;
}

export interface FileParserOptions {
  logger: Logger;
  /** Requests allowed to wait for the slot (default: unlimited, for BullMQ jobs). */
  maxWaiting?: number;
  maxWaitMs?: number;
  /** Test seam: another child script. */
  childUrl?: URL;
}

/** Source runs through tsx (dev, tests); the build emits `parser-child.js` next to the bundle. */
const FROM_SOURCE = import.meta.url.endsWith('.ts');
const CHILD_URL = new URL(FROM_SOURCE ? './parser-child.ts' : './parser-child.js', import.meta.url);

function childExecArgv(childUrl: URL): string[] {
  return [
    ...(childUrl.pathname.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []),
    `--max-old-space-size=${String(PARSER_HEAP_MB)}`,
    `--max-semi-space-size=${String(PARSER_SEMI_SPACE_MB)}`,
  ];
}

/** The child's own watchdog fires after the parent's timer, so the parent can name the reason. */
const WATCHDOG_GRACE_MS = 1_000;
const LOW_PRIORITY = 10;

interface Outcome {
  message: Exclude<ChildMessage, { type: 'started' }> | null;
  oomScoreRaised: boolean | undefined;
  signal: NodeJS.Signals | null;
}

/** V8 aborts on heap exhaustion; the watchdog and the kernel use SIGKILL. */
const MEMORY_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set([
  'SIGKILL',
  'SIGABRT',
  'SIGTRAP',
  'SIGILL',
]);

/** Sent to the whole process group (Ctrl+C, a supervisor), so the child can go first. */
const STOP_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set(['SIGTERM', 'SIGINT', 'SIGHUP']);

/** Runs one child to its end; resolves only once the process is gone and its memory is back. */
function runChild(
  child: ChildProcess,
  request: ParseRequest,
  onStop: (stop: (code: FileParseErrorCode) => void) => void,
  deadlineMs: number,
): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let stopped: FileParseErrorCode | undefined;
    let message: Outcome['message'] = null;
    let oomScoreRaised: boolean | undefined;
    let started = false;
    let invalid = false;

    const stop = (code: FileParseErrorCode): void => {
      if (message !== null) return;
      stopped ??= code;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      stop(started ? 'TIMEOUT' : 'START_FAILED');
    }, deadlineMs);
    onStop(stop);

    child.on('message', (raw) => {
      const parsed = ChildMessageSchema.safeParse(raw);
      if (parsed.success && parsed.data.type === 'started') {
        ({ oomScoreRaised } = parsed.data);
        started = true;
        return;
      }
      if (parsed.success && parsed.data.type !== 'started') message ??= parsed.data;
      else invalid = true;
      child.kill('SIGKILL');
    });
    // Never started, or IPC broke because the child died ('exit' follows in that case).
    child.on('error', (err) => {
      if (child.pid !== undefined) return;
      clearTimeout(timer);
      reject(new FileParseError('START_FAILED', { cause: err }));
    });
    child.once('exit', (_code, signal) => {
      clearTimeout(timer);
      // The file is only read after `started`, so an earlier end is not its fault.
      const code = stopped ?? (started || invalid ? undefined : 'START_FAILED');
      if (message === null && code !== undefined) reject(new FileParseError(code));
      else resolve({ message, oomScoreRaised, signal: invalid ? null : signal });
    });
    // Without a process there may be no IPC channel either; 'error' follows.
    if (child.pid === undefined) return;
    child.send(request, (err) => {
      // Delivery failed because the child is gone; 'exit' reports why.
      if (err !== null) child.kill('SIGKILL');
    });
  });
}

/** One slot; waiters leave the queue as soon as they give up, so they never start a child. */
function createSlot(options: { maxWaiting: number; maxWaitMs: number | undefined }) {
  interface Waiter {
    grant(): void;
    reject(code: FileParseErrorCode): void;
  }
  const waiting: Waiter[] = [];
  let taken = false;

  return {
    acquire(signal: AbortSignal | undefined): Promise<void> {
      if (!taken) {
        taken = true;
        return Promise.resolve();
      }
      if (waiting.length >= options.maxWaiting) return Promise.reject(new FileParseError('BUSY'));
      return new Promise((resolve, reject) => {
        const leave = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          const index = waiting.indexOf(waiter);
          if (index !== -1) waiting.splice(index, 1);
        };
        const waiter: Waiter = {
          grant() {
            leave();
            resolve();
          },
          reject(code) {
            leave();
            reject(new FileParseError(code));
          },
        };
        const onAbort = (): void => {
          waiter.reject('ABORTED');
        };
        const timer =
          options.maxWaitMs === undefined
            ? undefined
            : setTimeout(() => {
                waiter.reject('BUSY');
              }, options.maxWaitMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        waiting.push(waiter);
      });
    },
    release(): void {
      const next = waiting[0];
      if (next === undefined) taken = false;
      else next.grant();
    },
    rejectAll(code: FileParseErrorCode): void {
      for (const waiter of [...waiting]) waiter.reject(code);
    },
  };
}

function sizeOf(request: ParseRequest): number {
  return request.task === 'html' ? request.body.length : request.bytes.byteLength;
}

/**
 * Parses untrusted files in a throwaway child process, one at a time. Thread
 * limits are not enough: they ignore buffers outside the JS heap, and a 1 MB
 * PDF can inflate to gigabytes there.
 */
export function createFileParser(options: FileParserOptions): FileParser {
  const { logger } = options;
  const childUrl = options.childUrl ?? CHILD_URL;
  const slot = createSlot({
    maxWaiting: options.maxWaiting ?? Number.POSITIVE_INFINITY,
    maxWaitMs: options.maxWaitMs,
  });
  let stopActive: ((code: FileParseErrorCode) => void) | undefined;
  let shutDown = false;

  function assertWanted(signal: AbortSignal | undefined): void {
    if (shutDown) throw new FileParseError('SHUTDOWN');
    if (signal?.aborted === true) throw new FileParseError('ABORTED');
  }

  function start(deadlineMs: number): ChildProcess {
    let child: ChildProcess;
    try {
      child = fork(
        childUrl,
        [PARSER_MAX_RSS_BYTES, deadlineMs + WATCHDOG_GRACE_MS, process.pid].map(String),
        {
          // No secrets for the parser, and no inherited flags (`--inspect`, …).
          env: {},
          execArgv: childExecArgv(childUrl),
          serialization: 'advanced',
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        },
      );
    } catch (err: unknown) {
      throw new FileParseError('START_FAILED', { cause: err });
    }
    if (child.pid !== undefined) {
      try {
        os.setPriority(child.pid, LOW_PRIORITY);
      } catch (err: unknown) {
        // Only affects scheduling; the process may already be gone.
        logger.debug({ err }, 'parser priority not lowered');
      }
    }
    return child;
  }

  async function run(request: ParseRequest, parseOptions: ParseOptions): Promise<ParseResult> {
    const { signal, deadlineMs, correlationId } = parseOptions;
    const startedAt = performance.now();
    const fields: Record<string, unknown> = {
      correlationId,
      task: request.task,
      ...(request.task !== 'html' && { kind: request.kind }),
      sizeBytes: sizeOf(request),
    };
    const onAbort = (): void => stopActive?.('ABORTED');
    try {
      const outcome = await runChild(
        start(deadlineMs),
        request,
        (stop) => {
          stopActive = stop;
          signal?.addEventListener('abort', onAbort, { once: true });
        },
        deadlineMs,
      );
      fields.oomScoreRaised = outcome.oomScoreRaised;
      const { message } = outcome;
      if (message === null) {
        fields.signal = outcome.signal;
        if (outcome.signal !== null && STOP_SIGNALS.has(outcome.signal)) {
          throw new FileParseError('SHUTDOWN');
        }
        const outOfMemory = outcome.signal !== null && MEMORY_SIGNALS.has(outcome.signal);
        throw new FileParseError(outOfMemory ? 'MEMORY' : 'CRASH');
      }
      if (message.type === 'failure') {
        fields.errorName = message.errorName;
        throw new FileParseError(message.code);
      }
      return message.result;
    } catch (err: unknown) {
      logger.warn(
        {
          ...fields,
          reason: err instanceof FileParseError ? err.code : 'UNKNOWN',
          durationMs: Math.round(performance.now() - startedAt),
        },
        'file parsing failed',
      );
      throw err;
    } finally {
      stopActive = undefined;
      signal?.removeEventListener('abort', onAbort);
    }
  }

  function isResultFor<T extends ParseRequest>(
    request: T,
    result: ParseResult,
  ): result is Extract<ParseResult, { task: T['task'] }> {
    return result.task === request.task;
  }

  return {
    async parse(request, parseOptions) {
      assertWanted(parseOptions.signal);
      await slot.acquire(parseOptions.signal);
      try {
        // The slot can be granted in the same tick as an abort or a shutdown.
        assertWanted(parseOptions.signal);
        const result = await run(request, parseOptions);
        if (!isResultFor(request, result)) throw new FileParseError('CRASH');
        return result;
      } finally {
        slot.release();
      }
    },
    shutdown() {
      shutDown = true;
      slot.rejectAll('SHUTDOWN');
      stopActive?.('SHUTDOWN');
    },
  };
}
