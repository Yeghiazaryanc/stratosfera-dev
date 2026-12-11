'use client';

import {
  BotIcon,
  FlaskConicalIcon,
  Loader2Icon,
  LogOutIcon,
  type LucideIcon,
  ScissorsIcon,
  SettingsIcon,
  SparklesIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useLogout, useMe } from '@/hooks/use-session';
import { isApiError } from '@/lib/api-client';
import { cn } from '@/lib/utils';

const NAV: readonly { href: Route; label: string; icon: LucideIcon }[] = [
  { href: '/sandbox', label: 'Test Chat Sandbox', icon: FlaskConicalIcon },
  { href: '/ai-config', label: 'AI Persona & Hours', icon: BotIcon },
  { href: '/services', label: 'Services & Prices', icon: ScissorsIcon },
  { href: '/settings', label: 'Workspace Settings', icon: SettingsIcon },
];

function NavLinks({ orientation }: { orientation: 'vertical' | 'horizontal' }) {
  const pathname = usePathname();
  return (
    <ul className={cn('flex gap-1', orientation === 'vertical' ? 'flex-col' : 'overflow-x-auto')}>
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                active
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
              )}
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh" aria-busy="true" aria-label="Loading workspace">
      <div className="hidden w-64 border-r p-4 md:block">
        <Skeleton className="mb-6 h-8 w-40" />
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="mb-2 h-9 w-full" />
        ))}
      </div>
      <div className="flex-1 space-y-4 p-8">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    </div>
  );
}

export function DashboardShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const logout = useLogout();

  if (me.isPending) return <ShellSkeleton />;
  if (me.isError) {
    // 401 is handled globally (redirect to /login); keep the skeleton meanwhile.
    if (isApiError(me.error) && me.error.status === 401) return <ShellSkeleton />;
    return (
      <div className="mx-auto max-w-lg p-8">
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
  const logoutButton = (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        logout.mutate();
      }}
      disabled={logout.isPending}
      aria-label="Sign out"
    >
      {logout.isPending ? (
        <Loader2Icon className="animate-spin" aria-hidden="true" />
      ) : (
        <LogOutIcon aria-hidden="true" />
      )}
      <span className="md:inline">Sign out</span>
    </Button>
  );

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <aside className="hidden w-64 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex items-center gap-2 px-5 py-5 font-semibold tracking-tight">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <SparklesIcon className="size-4" aria-hidden="true" />
          </span>
          Stratosfera
        </div>
        <nav aria-label="Main" className="flex-1 px-3">
          <NavLinks orientation="vertical" />
        </nav>
        <div className="space-y-3 border-t p-4">
          <div className="space-y-1.5">
            <p className="truncate text-sm font-medium" title={tenant.name}>
              {tenant.name}
            </p>
            <div className="flex items-center gap-1.5">
              <Badge variant="secondary">{role}</Badge>
              <Badge variant="outline">{tenant.status}</Badge>
            </div>
            <p className="truncate text-xs text-muted-foreground" title={user.email}>
              {user.email}
            </p>
          </div>
          {logoutButton}
        </div>
      </aside>

      <header className="flex flex-col gap-2 border-b bg-card px-4 py-3 md:hidden">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-semibold">{tenant.name}</span>
            <Badge variant="secondary">{role}</Badge>
          </div>
          {logoutButton}
        </div>
        <nav aria-label="Main">
          <NavLinks orientation="horizontal" />
        </nav>
      </header>

      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
    </div>
  );
}
