import { randomUUID } from 'node:crypto';
import {
  PASSWORD_RESET_MAX_ATTEMPTS,
  PASSWORD_RESET_QUEUE,
  type PasswordResetJobPayload,
  PasswordResetJobPayloadSchema,
} from '@stratosfera/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger';

export const PASSWORD_RESET_JOB_NAME = 'password-reset-request';

/**
 * Producer side of the `password-reset` queue. POST /auth/forgot-password
 * enqueues exactly one job per accepted request, whether or not the email
 * matched a user, so the HTTP response time does not depend on it.
 */
export interface PasswordResetQueue {
  enqueue(payload: PasswordResetJobPayload): Promise<void>;
  close(): Promise<void>;
}

export function createPasswordResetQueue(options: {
  connection: Redis;
  prefix: string;
  logger: Logger;
}): PasswordResetQueue {
  const queue = new Queue<PasswordResetJobPayload>(PASSWORD_RESET_QUEUE, {
    connection: options.connection,
    prefix: options.prefix,
  });
  queue.on('error', (err: Error) => {
    options.logger.warn(
      { err: { name: err.name, message: err.message }, queue: queue.name },
      'bullmq queue error',
    );
  });
  return {
    async enqueue(payload) {
      await queue.add(PASSWORD_RESET_JOB_NAME, PasswordResetJobPayloadSchema.parse(payload), {
        jobId: `pwr-${randomUUID()}`,
        attempts: PASSWORD_RESET_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: 5_000 },
        // Ids only (never the email or token); short retention all the same.
        removeOnComplete: { age: 3_600, count: 1_000 },
        removeOnFail: { age: 86_400, count: 1_000 },
      });
    },
    async close() {
      await queue.close();
    },
  };
}
