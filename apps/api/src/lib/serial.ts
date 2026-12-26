export class SerialQueueFullError extends Error {
  constructor() {
    super('Too many tasks are waiting');
    this.name = 'SerialQueueFullError';
  }
}

/**
 * Runs tasks strictly one after another, in call order; a failure does not stop
 * the next. Tasks need their own timeout: one that hangs blocks all others.
 */
export function createSerialRunner(options: {
  maxWaiting: number;
}): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  let unfinished = 0;
  return (task) => {
    if (unfinished > options.maxWaiting) return Promise.reject(new SerialQueueFullError());
    unfinished += 1;
    const run = tail.then(task);
    const done = (): void => {
      unfinished -= 1;
    };
    tail = run.then(done, done);
    return run;
  };
}
