const FOUNDATION_ITEMS = [
  'pnpm monorepo with strict TypeScript',
  'PostgreSQL 16 + pgvector with Row-Level Security',
  'Redis 7',
  'Express 5 API with health probes',
  'CI quality gate',
] as const;

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-8 px-6 py-16">
      <header className="space-y-2">
        <p className="text-sm font-medium uppercase tracking-widest text-neutral-500">Phase 0</p>
        <h1 className="text-4xl font-semibold tracking-tight">Stratosfera</h1>
        <p className="text-neutral-600 dark:text-neutral-400">
          Multi-tenant AI Administrator — foundation build.
        </p>
      </header>

      <section aria-labelledby="foundation-heading" className="space-y-3">
        <h2 id="foundation-heading" className="text-lg font-medium">
          Foundation
        </h2>
        <ul className="divide-y divide-neutral-200 rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {FOUNDATION_ITEMS.map((item) => (
            <li key={item} className="flex items-center gap-3 px-4 py-3 text-sm">
              <span aria-hidden="true" className="size-2 rounded-full bg-emerald-500" />
              {item}
            </li>
          ))}
        </ul>
      </section>

      <p className="text-sm text-neutral-500">
        API readiness: <code className="font-mono">GET /health/ready</code>
      </p>
    </main>
  );
}
