import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    worker: 'src/worker.ts',
    // Started with fork() by both; must sit next to them in dist/.
    'parser-child': 'src/lib/file-parsing/parser-child.ts',
  },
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
