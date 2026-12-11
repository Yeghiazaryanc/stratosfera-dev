import { describe, expect, it } from 'vitest';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../server/password';

describe('scrypt password hashing', () => {
  it('produces scrypt$salt$hash and verifies', async () => {
    const hash = await hashPassword('DemoPass123!');
    expect(hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    await expect(verifyPassword('DemoPass123!', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong-pass1', hash)).resolves.toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same-pass1')).not.toBe(await hashPassword('same-pass1'));
  });

  it('never verifies against the dummy hash or malformed input', async () => {
    await expect(verifyPassword('anything1', DUMMY_PASSWORD_HASH)).resolves.toBe(false);
    await expect(verifyPassword('anything1', 'bcrypt$abc')).resolves.toBe(false);
  });
});
