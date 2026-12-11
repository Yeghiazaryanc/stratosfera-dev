import type { ReactNode } from 'react';
import { BrandLogo } from '@/components/brand/brand-mark';
import { ThemeToggle } from '@/components/theme/theme-toggle';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center gap-8 bg-gradient-to-b from-accent to-background px-4 py-12">
      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
      <BrandLogo className="text-lg" />
      <div className="w-full max-w-md">{children}</div>
    </main>
  );
}
