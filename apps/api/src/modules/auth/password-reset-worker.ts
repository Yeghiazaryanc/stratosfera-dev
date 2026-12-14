import {
  PASSWORD_RESET_QUEUE,
  type PasswordResetJobPayload,
  PasswordResetJobPayloadSchema,
} from '@stratosfera/shared';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';
import type { PasswordResetRequestOutcome, PasswordResetService } from './password-reset.service';

/** Validates the job payload at the boundary, then issues the token + email. */
export async function processPasswordResetJob(
  data: unknown,
  deps: { service: PasswordResetService; logger: Logger; jobId: string | undefined },
): Promise<PasswordResetRequestOutcome> {
  const parsed = PasswordResetJobPayloadSchema.safeParse(data);
  if (!parsed.success) {
    deps.logger.error({ jobId: deps.jobId, queue: PASSWORD_RESET_QUEUE }, 'invalid reset job');
    throw new UnrecoverableError('Invalid job payload');
  }
  return deps.service.requestReset(parsed.data);
}

export interface PasswordResetWorker {
  worker: Worker<PasswordResetJobPayload, PasswordResetRequestOutcome>;
  close(): Promise<void>;
}

export function createPasswordResetWorker(deps: {
  connection: Redis;
  prefix: string;
  service: PasswordResetService;
  logger: Logger;
  concurrency?: number;
}): PasswordResetWorker {
  const processor = (job: Job<unknown, PasswordResetRequestOutcome>) =>
    processPasswordResetJob(job.data, {
      service: deps.service,
      logger: deps.logger,
      jobId: job.id,
    });
  const worker = new Worker<PasswordResetJobPayload, PasswordResetRequestOutcome>(
    PASSWORD_RESET_QUEUE,
    processor,
    { connection: deps.connection, prefix: deps.prefix, concurrency: deps.concurrency ?? 5 },
  );
  worker.on('error', (err: Error) => {
    deps.logger.error({ err }, 'password reset worker error');
  });
  return {
    worker,
    async close() {
      await worker.close();
    },
  };
}
