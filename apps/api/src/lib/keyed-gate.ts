export interface KeyedGate {
  /**
   * Takes a slot for `key`, or answers `null` at once when the key or the whole
   * gate is full. The returned release works once; further calls do nothing.
   */
  tryAcquire(key: string): (() => void) | null;
}

export interface KeyedGateOptions {
  perKey: number;
  /** Slots shared by all keys (default: unlimited). */
  total?: number;
}

/**
 * In-process concurrency cap per key (tenant), so one tenant cannot hold a queue
 * that all tenants share. Relies on the deployment running one API and one worker
 * process: a second process would apply its own caps.
 */
export function createKeyedGate({
  perKey,
  total = Number.POSITIVE_INFINITY,
}: KeyedGateOptions): KeyedGate {
  const held = new Map<string, number>();
  let heldTotal = 0;

  return {
    tryAcquire(key) {
      const count = held.get(key) ?? 0;
      if (count >= perKey || heldTotal >= total) return null;
      held.set(key, count + 1);
      heldTotal += 1;

      let released = false;
      return () => {
        if (released) return;
        released = true;
        heldTotal -= 1;
        const left = (held.get(key) ?? 1) - 1;
        if (left <= 0) held.delete(key);
        else held.set(key, left);
      };
    },
  };
}
