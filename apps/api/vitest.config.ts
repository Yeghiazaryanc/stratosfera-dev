import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'vitest/config';

// Integration tests talk to the real Postgres (stratosfera_app) and Redis.
// Local: root .env; CI: variables injected directly (no file).
loadDotenv({ path: path.resolve(import.meta.dirname, '../../.env'), quiet: true });

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Integration tests share one database; run files sequentially.
    fileParallelism: false,
  },
});
