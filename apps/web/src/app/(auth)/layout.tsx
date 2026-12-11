import { SparklesIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-8 bg-gradient-to-b from-accent/60 to-background px-4 py-12">
      <div className="flex items-center gap-2 text-lg font-semibold tracking-tight">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <SparklesIcon className="size-4" aria-hidden="true" />
        </span>
        Stratosfera
      </div>
      <div className="w-full max-w-md">{children}</div>
    </main>
  );
}
