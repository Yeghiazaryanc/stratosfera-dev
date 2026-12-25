import { z } from 'zod';
import { SYNTAX_ERROR_MESSAGE, hasSyntaxError } from './error-serializer';
import type { Logger } from './logger';

/** Stable field for log-based alerting: exactly one per permanently failed job. */
export const WORKER_FINAL_FAILURE_ALERT = 'worker_job_final_failure';

const MAX_MESSAGE_LENGTH = 300;
/** Bounds the regex work on huge messages; well above what is finally logged. */
const MAX_SCANNED_LENGTH = 2_000;
const EMAIL = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+\.[^\s@"'<>(),;:]+/gu;
const PHONE = /\+?\d[\d\s().-]{6,}\d/gu;
const BEARER = /\bbearer\s+\S+/giu;

/** The only fields ever read from `job.data`; anything malformed is omitted. */
const JobTraceSchema = z.object({
  tenantId: z.uuid().optional().catch(undefined),
  correlationId: z
    .string()
    .regex(/^[\w.:-]{1,200}$/u)
    .optional()
    .catch(undefined),
});

export interface WorkerFailureEvent {
  queue: string;
  jobId: string | undefined;
  jobName: string | undefined;
  attemptsMade: number | undefined;
  maxAttempts: number | undefined;
  finalFailure: boolean;
  correlationId: string | undefined;
  tenantId: string | undefined;
  err: { name: string; message: string };
}

/** The parts of a BullMQ job this module reads. */
export interface FailedJob {
  id?: string | undefined;
  name: string;
  data: unknown;
  attemptsMade: number;
  opts: { attempts?: number | undefined };
}

interface FailureSource {
  readonly name: string;
  on(event: 'failed', listener: (job: FailedJob | undefined, err: Error) => void): unknown;
}

/** Error text without customer data: Prisma and parser errors quote their input. */
export function safeErrorMessage(err: Error): string {
  if (hasSyntaxError(err)) return SYNTAX_ERROR_MESSAGE;
  if (err.name.startsWith('PrismaClient')) {
    const code: unknown = Reflect.get(err, 'code');
    return typeof code === 'string' ? `Database error ${code}` : 'Database error';
  }
  return err.message
    .slice(0, MAX_SCANNED_LENGTH)
    .replace(BEARER, '[REDACTED]')
    .replace(EMAIL, '[REDACTED]')
    .replace(PHONE, '[REDACTED]')
    .slice(0, MAX_MESSAGE_LENGTH);
}

export function describeWorkerFailure(
  queue: string,
  job: FailedJob | undefined,
  err: Error,
): WorkerFailureEvent {
  const trace = JobTraceSchema.safeParse(job?.data);
  const maxAttempts = job === undefined ? undefined : Math.max(1, job.opts.attempts ?? 1);
  return {
    queue,
    jobId: job?.id,
    jobName: job?.name,
    attemptsMade: job?.attemptsMade,
    maxAttempts,
    // BullMQ counts the failed attempt before emitting. `UnrecoverableError`
    // skips the remaining attempts, and a job that stalled out may already be
    // deleted (undefined): neither will ever run again.
    finalFailure:
      job === undefined ||
      maxAttempts === undefined ||
      err.name === 'UnrecoverableError' ||
      job.attemptsMade >= maxAttempts,
    correlationId: trace.success ? trace.data.correlationId : undefined,
    tenantId: trace.success ? trace.data.tenantId : undefined,
    err: { name: err.name, message: safeErrorMessage(err) },
  };
}

/** Logs retries as `warn` and final failures as `error` + alert; never logs `job.data`. */
export function attachWorkerFailureHandler(
  worker: FailureSource,
  deps: { logger: Logger; onFinalFailure?: (event: WorkerFailureEvent) => void },
): void {
  worker.on('failed', (job, err) => {
    const event = describeWorkerFailure(worker.name, job, err);
    if (!event.finalFailure) {
      deps.logger.warn(event, 'worker job attempt failed; will retry');
      return;
    }
    deps.logger.error({ alert: WORKER_FINAL_FAILURE_ALERT, ...event }, 'worker job failed');
    deps.onFinalFailure?.(event);
  });
}
