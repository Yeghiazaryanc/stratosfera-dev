import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/worker.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Workspace packages ship TypeScript source: bundle them. Everything else
  // (including @prisma/client and its native engine) stays external.
  noExternal: [/^@stratosfera\//],
  external: ['@prisma/client'],
});
