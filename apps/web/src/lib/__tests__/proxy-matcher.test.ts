import { unstable_doesMiddlewareMatch as matches } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';
import { config } from '../../proxy';

describe('proxy matcher', () => {
  // The rewrite and Express ignore case, so every spelling must be signed.
  it.each([
    '/api/v1/auth/login',
    '/api/v1/auth/forgot-password',
    '/api/v1/AUTH/login',
    '/API/V1/Auth/LOGIN',
  ])('covers %s', (url) => {
    expect(matches({ config, url })).toBe(true);
  });

  it.each([
    '/api/v1/inbox/stream',
    '/api/v1/knowledge/upload',
    '/api/v1/authors',
    '/api/v1/sandbox/auth/x',
    '/login',
  ])('leaves out %s, whose body or stream must not be buffered', (url) => {
    expect(matches({ config, url })).toBe(false);
  });
});
