import { disconnectPrisma } from '@stratosfera/db';
import { afterAll, describe, expect, it } from 'vitest';
import { loadApiEnv } from '../config/env';
import {
  type DbRoleQuery,
  checkDbRole,
  mustEnforceDbRole,
  queryAppDbRole,
} from '../lib/db-role-guard';
import { createCapturingLogger } from './helpers/test-app';

const row = (rolsuper: boolean, rolbypassrls: boolean) => [
  { role_name: 'some_role', rolsuper, rolbypassrls },
];
const SECRET_URL = 'postgresql://some_role:hunter2@db.internal:5432/app';

const UNSAFE: readonly [string, DbRoleQuery][] = [
  ['a superuser', () => Promise.resolve(row(true, false))],
  ['a BYPASSRLS role', () => Promise.resolve(row(false, true))],
  ['a missing pg_roles row', () => Promise.resolve([])],
  ['an unexpected result', () => Promise.resolve([{ role_name: 'some_role' }])],
  ['a failed query', () => Promise.reject(new Error(`cannot reach ${SECRET_URL}`))],
];

async function run(query: DbRoleQuery, enforce: boolean) {
  const { logger, output } = createCapturingLogger();
  const allowed = await checkDbRole({ query, enforce, logger });
  return { allowed, output: output(), lines: output().split('\n').filter(Boolean) };
}

afterAll(async () => {
  await disconnectPrisma();
});

describe('checkDbRole', () => {
  it.each(UNSAFE)('refuses %s when enforced, without leaking the connection', async (_n, query) => {
    const { allowed, output, lines } = await run(query, true);
    expect(allowed).toBe(false);
    expect(lines).toHaveLength(1);
    expect(output).toContain('"level":60');
    expect(output).not.toMatch(/hunter2|db\.internal/u);
  });

  it.each(UNSAFE)('only warns once about %s when not enforced', async (_n, query) => {
    const { allowed, output, lines } = await run(query, false);
    expect(allowed).toBe(true);
    expect(lines).toHaveLength(1);
    expect(output).toContain('"level":40');
    expect(output).not.toMatch(/hunter2|db\.internal/u);
  });

  it('treats a database that never answers as unsafe', async () => {
    const { logger } = createCapturingLogger();
    const query: DbRoleQuery = () => new Promise(() => undefined);
    expect(await checkDbRole({ query, enforce: true, logger, timeoutMs: 20 })).toBe(false);
  });

  it('is always enforced in production; the flag only adds enforcement elsewhere', () => {
    const base = {
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'y'.repeat(32),
    };
    const flag = (value?: string) =>
      loadApiEnv({ ...base, ENFORCE_NON_BYPASS_RLS: value }).ENFORCE_NON_BYPASS_RLS;
    expect([flag(), flag(''), flag('false'), flag('true')]).toEqual([false, false, false, true]);
    const enforced = (NODE_ENV: string, value: boolean) =>
      mustEnforceDbRole({ NODE_ENV, ENFORCE_NON_BYPASS_RLS: value });
    expect(enforced('production', false)).toBe(true);
    expect(enforced('development', true)).toBe(true);
    expect(enforced('development', false)).toBe(false);
  });

  it('passes silently on the real application role', async () => {
    const { allowed, output } = await run(queryAppDbRole, true);
    expect(allowed).toBe(true);
    expect(output).toBe('');
  });
});
