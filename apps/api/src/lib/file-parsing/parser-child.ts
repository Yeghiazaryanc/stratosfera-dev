/**
 * Entry point of the parser child process: one file, then the parent kills it.
 * Started by `parser-process.ts`; never import it.
 */
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { failureCode, parseFile } from './parse-file';
import { ChildArgsSchema, type ChildMessage, ParseRequestSchema } from './protocol';

/**
 * Runs on its own thread, because a hostile file can block the main one for
 * good: IPC events and timers would then never fire. It also covers a parent
 * that died, which leaves this process with another parent id.
 */
const WATCHDOG = `
const { workerData: limits } = require('node:worker_threads');
const startedAt = performance.now();
setInterval(() => {
  if (
    process.memoryUsage.rss() > limits.maxRssBytes ||
    performance.now() - startedAt > limits.deadlineMs ||
    process.ppid !== limits.parentPid
  ) {
    process.kill(process.pid, 'SIGKILL');
  }
}, 20);
`;

/** Linux: if the container runs out of memory, the kernel kills this process first. */
function raiseOomScore(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    writeFileSync('/proc/self/oom_score_adj', '1000');
    return true;
  } catch {
    // Best effort: the outcome is reported to the parent, and the memory cap applies anyway.
    return false;
  }
}

function send(message: ChildMessage): void {
  process.send?.(message);
}

const [maxRssBytes, deadlineMs, parentPid] = ChildArgsSchema.parse(process.argv.slice(2));
const oomScoreRaised = raiseOomScore();
const watchdog = new Worker(WATCHDOG, {
  eval: true,
  execArgv: [],
  workerData: { maxRssBytes, deadlineMs, parentPid },
  resourceLimits: { maxOldGenerationSizeMb: 16 },
});
process.once('disconnect', () => process.exit(0));

const message = once(process, 'message');
await once(watchdog, 'online');
send({ type: 'started', oomScoreRaised });

try {
  const received: unknown[] = await message;
  send({ type: 'result', result: await parseFile(ParseRequestSchema.parse(received[0])) });
} catch (err: unknown) {
  const name = err instanceof Error ? err.name : '';
  send({
    type: 'failure',
    code: failureCode(err),
    errorName: /^\w{1,60}$/u.test(name) ? name : 'UnknownError',
  });
}
