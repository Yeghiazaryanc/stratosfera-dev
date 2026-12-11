'use client';

import {
  BookOpenIcon,
  BotIcon,
  CalendarDaysIcon,
  CameraIcon,
  Loader2Icon,
  LogOutIcon,
  type LucideIcon,
  MenuIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  ScissorsIcon,
  SettingsIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ErrorState } from '@/components/async-states';
import { BrandLogo, BrandMark } from '@/components/brand/brand-mark';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useLogout, useMe } from '@/hooks/use-session';
import { isApiError } from '@/lib/api-client';
import { cn } from '@/lib/utils';

const NAV: readonly { href: Route; label: string; icon: LucideIcon }[] = [
  { href: '/sandbox', label: 'Live Test Chat', icon: MessagesSquareIcon },
  { href: '/knowledge', label: 'Knowledge Base', icon: BookOpenIcon },
  { href: '/ai-config', label: 'AI Tone & Voice', icon: BotIcon },
  { href: '/services', label: 'Services & Prices', icon: ScissorsIcon },
  { href: '/settings', label: 'Workspace Settings', icon: SettingsIcon },
];

const CHANNELS: readonly { label: string; icon: LucideIcon; phase: string }[] = [
  { label: 'WhatsApp Business', icon: MessageCircleIcon, phase: 'Phase 4' },
  { label: 'Instagram Direct', icon: CameraIcon, phase: 'Phase 4' },
  { label: 'Google Calendar', icon: CalendarDaysIcon, phase: 'Phase 3' },
];

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <ul className="flex flex-col gap-0.5">
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <li key={href}>
            <Link
              href={href}
              {...(onNavigate !== undefined && { onClick: onNavigate })}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'relative flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:min-h-10',
                active
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:inset-y-1.5 before:-left-3 before:w-1 before:rounded-r-full before:bg-primary'
                  : 'text-sidebar-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ChannelsBlock() {
  return (
    <section aria-labelledby="channels-heading" className="space-y-2">
      <h2
        id="channels-heading"
        className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase"
      >
        Channels
      </h2>
      <ul className="space-y-1">
        {CHANNELS.map(({ label, icon: Icon, phase }) => (
          <li
            key={label}
            className="flex min-h-10 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground"
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <Badge variant="muted" title={`Coming soon (${phase})`}>
              Soon
            </Badge>
          </li>
        ))}
      </ul>
      <p className="px-3 text-xs text-muted-foreground">Coming soon (Phase 3–4)</p>
    </section>
  );
}

function SidebarBody({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center px-5">
        <BrandLogo />
      </div>
      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-3">
        <NavLinks {...(onNavigate !== undefined && { onNavigate })} />
      </nav>
      <div className="border-t px-3 py-4">
        <ChannelsBlock />
      </div>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh" aria-busy="true" aria-label="Loading workspace">
      <div className="hidden w-64 border-r bg-sidebar p-4 lg:block">
        <Skeleton className="mb-6 h-8 w-40" />
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="mb-2 h-10 w-full" />
        ))}
      </div>
      <div className="flex-1">
        <div className="h-14 border-b bg-card" />
        <div className="space-y-4 p-4 md:p-8">
          <Skeleton className="h-8 w-64 max-w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </div>
  );
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const logout = useLogout();
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);

  if (me.isPending) return <ShellSkeleton />;
  if (me.isError) {
    // 401 is handled globally (redirect to /login); keep the skeleton meanwhile.
    if (isApiError(me.error) && me.error.status === 401) return <ShellSkeleton />;
    return (
      <div className="mx-auto max-w-lg p-4 md:p-8">
        <ErrorState
          error={me.error}
          onRetry={() => {
            void me.refetch();
          }}
          retrying={me.isFetching}
          title="Could not load your workspace"
        />
      </div>
    );
  }

  const { user, tenant, role } = me.data;
  const fullBleed = pathname === '/sandbox' || pathname.startsWith('/sandbox/');

  return (
    <div className="flex min-h-dvh overflow-x-hidden">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 border-r bg-sidebar lg:block">
        <SidebarBody />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-card/95 px-2 backdrop-blur supports-[backdrop-filter]:bg-card/80 lg:px-6">
          <Sheet open={navOpen} onOpenChange={setNavOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-label="Open navigation"
              >
                <MenuIcon aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="bg-sidebar">
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              <SheetDescription className="sr-only">Main navigation and channels</SheetDescription>
              <SidebarBody
                onNavigate={() => {
                  setNavOpen(false);
                }}
              />
            </SheetContent>
          </Sheet>
          <BrandMark className="size-7 text-sm lg:hidden" />

          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate text-sm font-semibold" title={tenant.name}>
              {tenant.name}
            </span>
            <Badge variant="secondary" className="hidden sm:inline-flex">
              {role}
            </Badge>
          </div>

          <span
            className="hidden max-w-48 truncate text-xs text-muted-foreground xl:inline"
            title={user.email}
          >
            {user.email}
          </span>
          <ThemeToggle />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              logout.mutate();
            }}
            disabled={logout.isPending}
            aria-label="Sign out"
            className="min-w-11"
          >
            {logout.isPending ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <LogOutIcon aria-hidden="true" />
            )}
            <span className="hidden md:inline">Sign out</span>
          </Button>
        </header>

        <main
          className={cn(
            'min-w-0 flex-1',
            fullBleed ? 'md:px-6 md:py-4' : 'px-4 py-6 md:px-8 md:py-8',
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
