import type { Redis } from 'ioredis';
import { z } from 'zod';

/** Buffer / generation keys live this long after the last push (seconds). */
export const DEBOUNCE_KEY_TTL_SEC = 180;
/** Drained ids survive this long so a BullMQ retry of the same generation can reuse them. */
export const DEBOUNCE_INFLIGHT_TTL_SEC = 300;
/** Upper bound of buffered messages per conversation. */
export const DEBOUNCE_MAX_BUFFERED = 50;

export function debounceKeys(tenantId: string, conversationId: string) {
  return {
    msgs: `debounce:msgs:${tenantId}:${conversationId}`,
    gen: `debounce:gen:${tenantId}:${conversationId}`,
    inflight: (generation: number) =>
      `debounce:inflight:${tenantId}:${conversationId}:${String(generation)}`,
  };
}

export type DrainResult =
  | { status: 'superseded' }
  | { status: 'empty' }
  | { status: 'ready'; messageIds: string[]; retry: boolean };

/**
 * Per-conversation burst buffer for omnichannel AI replies.
 *
 * - `push` appends a message id and bumps the generation; the caller then
 *   schedules a delayed job carrying that generation.
 * - `drain(gen)` (atomic) returns the ids to answer: a retry of the same
 *   generation re-reads its `inflight` copy (no customer message is lost on a
 *   transient LLM / Meta failure); a newer generation supersedes the job and
 *   any orphaned inflight ids are put back at the head of the buffer.
 * - `ack(gen)` deletes the inflight copy (success or terminal failure only).
 * - `cancel` supersedes pending jobs and clears the buffer (human takeover).
 */
export interface DebounceStore {
  push(tenantId: string, conversationId: string, messageId: string): Promise<number>;
  drain(tenantId: string, conversationId: string, generation: number): Promise<DrainResult>;
  ack(tenantId: string, conversationId: string, generation: number): Promise<void>;
  cancel(tenantId: string, conversationId: string): Promise<void>;
}

const PUSH_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], -tonumber(ARGV[3]), -1)
redis.call('EXPIRE', KEYS[1], ARGV[2])
local gen = redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[2])
return gen
`;

const DRAIN_SCRIPT = `
local inflight = redis.call('LRANGE', KEYS[3], 0, -1)
local current = redis.call('GET', KEYS[2])
if current ~= ARGV[1] then
  if #inflight > 0 then
    for i = #inflight, 1, -1 do redis.call('LPUSH', KEYS[1], inflight[i]) end
    redis.call('EXPIRE', KEYS[1], ARGV[3])
    redis.call('DEL', KEYS[3])
  end
  return {'superseded'}
end
if #inflight > 0 then
  redis.call('EXPIRE', KEYS[3], ARGV[2])
  local out = {'retry'}
  for i = 1, #inflight do out[#out + 1] = inflight[i] end
  return out
end
local ids = redis.call('LRANGE', KEYS[1], 0, -1)
if #ids == 0 then return {'empty'} end
for i = 1, #ids do redis.call('RPUSH', KEYS[3], ids[i]) end
redis.call('EXPIRE', KEYS[3], ARGV[2])
redis.call('DEL', KEYS[1])
local out = {'ready'}
for i = 1, #ids do out[#out + 1] = ids[i] end
return out
`;

const CANCEL_SCRIPT = `
redis.call('DEL', KEYS[1])
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], ARGV[1])
return 1
`;

const DrainReplySchema = z
  .tuple([z.enum(['superseded', 'empty', 'retry', 'ready'])])
  .rest(z.string());

function toDrainResult(reply: unknown): DrainResult {
  const [status, ...ids] = DrainReplySchema.parse(reply);
  if (status === 'superseded') return { status };
  if (status === 'empty') return { status };
  return { status: 'ready', messageIds: ids, retry: status === 'retry' };
}

export function createRedisDebounceStore(redis: Redis): DebounceStore {
  return {
    async push(tenantId, conversationId, messageId) {
      const keys = debounceKeys(tenantId, conversationId);
      const gen = await redis.eval(
        PUSH_SCRIPT,
        2,
        keys.msgs,
        keys.gen,
        messageId,
        String(DEBOUNCE_KEY_TTL_SEC),
        String(DEBOUNCE_MAX_BUFFERED),
      );
      return z.number().int().positive().parse(gen);
    },
    async drain(tenantId, conversationId, generation) {
      const keys = debounceKeys(tenantId, conversationId);
      const reply = await redis.eval(
        DRAIN_SCRIPT,
        3,
        keys.msgs,
        keys.gen,
        keys.inflight(generation),
        String(generation),
        String(DEBOUNCE_INFLIGHT_TTL_SEC),
        String(DEBOUNCE_KEY_TTL_SEC),
      );
      return toDrainResult(reply);
    },
    async ack(tenantId, conversationId, generation) {
      await redis.del(debounceKeys(tenantId, conversationId).inflight(generation));
    },
    async cancel(tenantId, conversationId) {
      const keys = debounceKeys(tenantId, conversationId);
      await redis.eval(CANCEL_SCRIPT, 2, keys.msgs, keys.gen, String(DEBOUNCE_KEY_TTL_SEC));
    },
  };
}

/** In-memory store with the same semantics (unit tests); no TTLs. */
export function createMemoryDebounceStore(): DebounceStore & {
  buffered(tenantId: string, conversationId: string): string[];
  inflight(tenantId: string, conversationId: string, generation: number): string[];
} {
  const lists = new Map<string, string[]>();
  const gens = new Map<string, number>();
  const list = (key: string) => lists.get(key) ?? [];
  return {
    buffered: (t, c) => [...list(debounceKeys(t, c).msgs)],
    inflight: (t, c, g) => [...list(debounceKeys(t, c).inflight(g))],
    push(tenantId, conversationId, messageId) {
      const keys = debounceKeys(tenantId, conversationId);
      lists.set(keys.msgs, [...list(keys.msgs), messageId].slice(-DEBOUNCE_MAX_BUFFERED));
      const gen = (gens.get(keys.gen) ?? 0) + 1;
      gens.set(keys.gen, gen);
      return Promise.resolve(gen);
    },
    drain(tenantId, conversationId, generation) {
      const keys = debounceKeys(tenantId, conversationId);
      const inflightKey = keys.inflight(generation);
      const inflight = list(inflightKey);
      if (gens.get(keys.gen) !== generation) {
        if (inflight.length > 0) {
          lists.set(keys.msgs, [...inflight, ...list(keys.msgs)]);
          lists.delete(inflightKey);
        }
        return Promise.resolve({ status: 'superseded' });
      }
      if (inflight.length > 0) {
        return Promise.resolve({ status: 'ready', messageIds: [...inflight], retry: true });
      }
      const ids = list(keys.msgs);
      if (ids.length === 0) return Promise.resolve({ status: 'empty' });
      lists.set(inflightKey, [...ids]);
      lists.delete(keys.msgs);
      return Promise.resolve({ status: 'ready', messageIds: [...ids], retry: false });
    },
    ack(tenantId, conversationId, generation) {
      lists.delete(debounceKeys(tenantId, conversationId).inflight(generation));
      return Promise.resolve();
    },
    cancel(tenantId, conversationId) {
      const keys = debounceKeys(tenantId, conversationId);
      lists.delete(keys.msgs);
      gens.set(keys.gen, (gens.get(keys.gen) ?? 0) + 1);
      return Promise.resolve();
    },
  };
}
