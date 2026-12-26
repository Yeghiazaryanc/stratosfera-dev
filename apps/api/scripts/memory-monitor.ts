/**
 * Memory sampler of `docker-compose.loadtest.yml`; soak-test.ts reads its log.
 * Uses only Node built-ins, so plain `node` runs it.
 *
 * Once a second, per container:
 *   `<unix s> <container id> <highest use> <memory.peak> <oom_kill> <oom>`
 * "Use" is what the kernel cannot drop: `memory.peak` also counts file cache,
 * which fills any limit without harm. Sampled every 20 ms, because a spike that
 * ends in an OOM kill can take less than a second.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const PARENTS = ['/cg/docker', '/cg/system.slice'];

function containers(): { id: string; dir: string }[] {
  return PARENTS.flatMap((parent) => {
    try {
      return readdirSync(parent).flatMap((name) => {
        const id = /^(?:docker-)?([0-9a-f]{64})(?:\.scope)?$/u.exec(name)?.[1];
        return id === undefined ? [] : [{ id, dir: `${parent}/${name}` }];
      });
    } catch {
      return []; // Only one of the two layouts exists, depending on the cgroup driver.
    }
  });
}

function field(text: string, name: string): number {
  return Number(new RegExp(`^${name} (\\d+)$`, 'mu').exec(text)?.[1] ?? 0);
}

const highest = new Map<string, number>();
for (let round = 0; ; round += 1) {
  const now = Math.floor(Date.now() / 1_000);
  for (const { id, dir } of containers()) {
    try {
      const stat = readFileSync(`${dir}/memory.stat`, 'utf8');
      const used = ['anon', 'kernel', 'sock', 'shmem'].reduce((sum, f) => sum + field(stat, f), 0);
      highest.set(id, Math.max(highest.get(id) ?? 0, used));
      if (round % 50 !== 0) continue;
      const peak = readFileSync(`${dir}/memory.peak`, 'utf8').trim();
      const events = readFileSync(`${dir}/memory.events`, 'utf8');
      process.stdout.write(
        `${String(now)} ${id} ${String(highest.get(id))} ${peak} ${String(field(events, 'oom_kill'))} ${String(field(events, 'oom'))}\n`,
      );
      highest.delete(id);
    } catch (err: unknown) {
      // The container stopped between the listing and the read.
      if (!(err instanceof Error && 'code' in err)) throw err;
    }
  }
  await sleep(20);
}
