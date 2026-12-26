import { describe, expect, it } from 'vitest';
import { createSerialRunner, SerialQueueFullError } from '../lib/serial';

describe('serial runner', () => {
  it('starts a task only after the previous one ended, also when that one failed', async () => {
    const serial = createSerialRunner({ maxWaiting: 2 });
    const log: string[] = [];
    const task = (name: string, fail = false) =>
      serial(async () => {
        log.push(`${name} start`);
        await Promise.resolve();
        log.push(`${name} end`);
        if (fail) throw new Error(name);
        return name;
      });
    const results = await Promise.allSettled([task('a'), task('b', true), task('c')]);
    expect(log).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  });

  it('refuses a task when too many are waiting, and accepts again afterwards', async () => {
    const serial = createSerialRunner({ maxWaiting: 1 });
    const ok = () => Promise.resolve('ok');
    const accepted = [serial(ok), serial(ok)];
    await expect(serial(ok)).rejects.toBeInstanceOf(SerialQueueFullError);
    expect(await Promise.all(accepted)).toEqual(['ok', 'ok']);
    expect(await serial(ok)).toBe('ok');
  });
});
