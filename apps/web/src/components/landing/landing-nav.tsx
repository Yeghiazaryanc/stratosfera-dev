'use client';

import { LayoutDashboardIcon, MenuIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { BrandLogo } from '@/components/brand/brand-mark';
import { LocaleSwitcher } from '@/components/i18n/locale-switcher';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { usePublicSession } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';

export const LANDING_SECTIONS = ['features', 'industries', 'roi', 'pricing'] as const;

/** Auth-aware CTAs. The session probe never blocks SSR and never redirects. */
function AuthActions({ stacked = false }: { stacked?: boolean }) {
  const { t } = useI18n();
  const session = usePublicSession();
  const cls = stacked ? 'w-full' : undefined;

  if (session.isSuccess) {
    return (
      <Button asChild className={cls}>
        <Link href="/dashboard">
          <LayoutDashboardIcon aria-hidden="true" />
          {t.landing.nav.openDashboard}
        </Link>
      </Button>
    );
  }
  return (
    <>
      <Button asChild variant="ghost" className={stacked ? 'w-full' : 'hidden sm:inline-flex'}>
        <Link href="/login">{t.landing.nav.signIn}</Link>
      </Button>
      <Button asChild className={stacked ? 'w-full' : 'hidden sm:inline-flex'}>
        <Link href="/register">{t.landing.nav.startTrial}</Link>
      </Button>
    </>
  );
}

export function LandingNav() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const labels = t.landing.nav;

  return (
    <header className="sticky top-0 z-40 border-b bg-card/90 backdrop-blur supports-[backdrop-filter]:bg-card/75">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-4">
        <Link
          href="/"
          className="flex min-h-11 shrink-0 items-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <BrandLogo />
        </Link>

        <nav aria-label={t.nav.main} className="ml-6 hidden flex-1 items-center gap-1 lg:flex">
          {LANDING_SECTIONS.map((id) => (
            <a
              key={id}
              href={`#${id}`}
              className="rounded-md px-3 py-2 text-sm font-medium text-subtle-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {labels[id]}
            </a>
          ))}
        </nav>
        <div className="flex-1 lg:hidden" />

        <LocaleSwitcher />
        <ThemeToggle />
        <div className="hidden items-center gap-2 sm:flex">
          <AuthActions />
        </div>

        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label={labels.menu}>
              <MenuIcon aria-hidden="true" />
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="flex flex-col gap-4 p-4">
            <SheetTitle>{labels.menu}</SheetTitle>
            <SheetDescription className="sr-only">Stratosfera</SheetDescription>
            <nav aria-label={labels.menu} className="flex flex-col gap-1">
              {LANDING_SECTIONS.map((id) => (
                <a
                  key={id}
                  href={`#${id}`}
                  onClick={() => {
                    setOpen(false);
                  }}
                  className="flex min-h-11 items-center rounded-md px-3 text-base font-medium hover:bg-muted"
                >
                  {labels[id]}
                </a>
              ))}
            </nav>
            <div className="mt-auto flex flex-col gap-2 border-t pt-4">
              <AuthActions stacked />
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </header>
  );
}
