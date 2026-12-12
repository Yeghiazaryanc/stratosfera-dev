'use client';

import {
  BookOpenIcon,
  BotIcon,
  CalendarCheckIcon,
  CalendarDaysIcon,
  CameraIcon,
  CreditCardIcon,
  InboxIcon,
  LayoutDashboardIcon,
  Loader2Icon,
  LogOutIcon,
  type LucideIcon,
  MenuIcon,
  MessageCircleIcon,
  MessagesSquareIcon,
  MessageSquareHeartIcon,
  ScissorsIcon,
  SettingsIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useRef, useState } from 'react';
import { ErrorState } from '@/components/async-states';
import { BillingBanner } from '@/components/billing/billing-banner';
import { FeedbackDialog } from '@/components/feedback/feedback-dialog';
import { BrandLogo, BrandMark } from '@/components/brand/brand-mark';
import { LocaleSwitcher } from '@/components/i18n/locale-switcher';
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
import { useChannels } from '@/hooks/use-channels';
import { useInboxSummary } from '@/hooks/use-inbox';
import { useInboxStream } from '@/hooks/use-inbox-stream';
import { useLogout, useMe } from '@/hooks/use-session';
import { isApiError } from '@/lib/api-client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

type NavKey = keyof Pick<
  Dictionary['nav'],
  | 'dashboard'
  | 'inbox'
  | 'sandbox'
  | 'bookings'
  | 'knowledge'
  | 'aiConfig'
  | 'services'
  | 'billing'
  | 'settings'
>;

const NAV: readonly { href: Route; key: NavKey; icon: LucideIcon }[] = [
  { href: '/dashboard', key: 'dashboard', icon: LayoutDashboardIcon },
  { href: '/inbox', key: 'inbox', icon: InboxIcon },
  { href: '/sandbox', key: 'sandbox', icon: MessagesSquareIcon },
  { href: '/bookings', key: 'bookings', icon: CalendarCheckIcon },
  { href: '/knowledge', key: 'knowledge', icon: BookOpenIcon },
  { href: '/ai-config', key: 'aiConfig', icon: BotIcon },
  { href: '/services', key: 'services', icon: ScissorsIcon },
  { href: '/billing', key: 'billing', icon: CreditCardIcon },
  { href: '/settings', key: 'settings', icon: SettingsIcon },
];

const CHANNELS: readonly {
  key: 'whatsapp' | 'instagram' | 'googleCalendar';
  type: 'WHATSAPP' | 'INSTAGRAM' | 'GOOGLE_CALENDAR';
  icon: LucideIcon;
  href: Route;
}[] = [
  { key: 'whatsapp', type: 'WHATSAPP', icon: MessageCircleIcon, href: '/channels' },
  { key: 'instagram', type: 'INSTAGRAM', icon: CameraIcon, href: '/channels' },
  { key: 'googleCalendar', type: 'GOOGLE_CALENDAR', icon: CalendarDaysIcon, href: '/channels' },
];

/** Live Inbox badge: conversations waiting for a human win over plain unread. */
function InboxBadge() {
  const { t } = useI18n();
  const summary = useInboxSummary();
  if (summary.data === undefined) return null;
  const { needsHuman, unreadTotal } = summary.data;
  if (needsHuman > 0) {
    return (
      <Badge variant="destructive" title={fmt(t.nav.needsHuman, { n: needsHuman })}>
        {needsHuman > 99 ? '99+' : needsHuman}
        <span className="sr-only">{fmt(t.nav.needsHuman, { n: needsHuman })}</span>
      </Badge>
    );
  }
  if (unreadTotal === 0) return null;
  return (
    <Badge variant="info" title={fmt(t.inbox.unread, { n: unreadTotal })}>
      {unreadTotal > 99 ? '99+' : unreadTotal}
      <span className="sr-only">{fmt(t.inbox.unread, { n: unreadTotal })}</span>
    </Badge>
  );
}

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { t } = useI18n();
  return (
    <ul className="flex flex-col gap-0.5">
      {NAV.map(({ href, key, icon: Icon }) => {
        const label = t.nav[key];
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
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {key === 'inbox' && <InboxBadge />}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ChannelsBlock({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useI18n();
  const channels = useChannels({ staleTime: 60_000 });
  return (
    <section aria-labelledby="channels-heading" className="space-y-2">
      <h2
        id="channels-heading"
        className="px-3 text-xs font-medium tracking-wide text-muted-foreground uppercase"
      >
        {t.nav.channels}
      </h2>
      <ul className="space-y-1">
        {CHANNELS.map(({ key, type, icon: Icon, href }) => {
          const item = channels.data?.items.find((i) => i.type === type);
          const connected = item?.connected === true;
          return (
            <li key={key}>
              <Link
                href={href}
                {...(onNavigate !== undefined && { onClick: onNavigate })}
                className="flex min-h-10 items-center gap-3 rounded-md px-3 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t.nav[key]}</span>
                {channels.data === undefined ? null : connected ? (
                  <Badge variant="success">{t.common.connected}</Badge>
                ) : (
                  <Badge variant="muted">{t.nav.setUp}</Badge>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="px-3 text-xs text-muted-foreground">{t.nav.channelsNote}</p>
    </section>
  );
}

function LegalLinks() {
  const { t } = useI18n();
  return (
    <nav aria-label={t.landing.footer.legal} className="flex gap-1 px-1 pt-3 text-xs">
      <Link
        href="/privacy"
        className="inline-flex min-h-11 items-center rounded-md px-2 text-muted-foreground hover:text-foreground md:min-h-8"
      >
        {t.nav.privacy}
      </Link>
      <Link
        href="/terms"
        className="inline-flex min-h-11 items-center rounded-md px-2 text-muted-foreground hover:text-foreground md:min-h-8"
      >
        {t.nav.terms}
      </Link>
    </nav>
  );
}

/** Subtle bottom-of-sidebar trigger for the "Feedback & Ideas" modal. */
function FeedbackTrigger({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mt-3 flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-10"
    >
      <MessageSquareHeartIcon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-left rtl:text-right">{t.nav.feedback}</span>
    </button>
  );
}

function SidebarBody({
  onNavigate,
  onFeedback,
}: {
  onNavigate?: () => void;
  onFeedback: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center px-5">
        <BrandLogo />
      </div>
      <nav aria-label={t.nav.main} className="flex-1 overflow-y-auto px-3 py-3">
        <NavLinks {...(onNavigate !== undefined && { onNavigate })} />
      </nav>
      <div className="border-t px-3 py-4">
        <ChannelsBlock {...(onNavigate !== undefined && { onNavigate })} />
        <FeedbackTrigger onOpen={onFeedback} />
        <LegalLinks />
      </div>
    </div>
  );
}

function ShellSkeleton() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-dvh" aria-busy="true" aria-label={t.nav.loadingWorkspace}>
      <div className="hidden w-64 border-r bg-sidebar p-4 lg:block">
        <Skeleton className="mb-6 h-8 w-40" />
        {Array.from({ length: 6 }, (_, i) => (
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
  const { t } = useI18n();
  const logout = useLogout();
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Set while the mobile sheet hands off to the Feedback dialog, so the sheet
  // does not return focus to the (soon aria-hidden) hamburger trigger.
  const handOffFocusRef = useRef(false);
  const openFeedback = () => {
    if (navOpen) handOffFocusRef.current = true;
    setNavOpen(false);
    setFeedbackOpen(true);
  };
  // One Live Inbox SSE stream per tab, opened once the session is known.
  useInboxStream(me.isSuccess);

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
          title={t.nav.workspaceError}
        />
      </div>
    );
  }

  const { user, tenant, role } = me.data;
  const fullBleed =
    pathname === '/sandbox' ||
    pathname.startsWith('/sandbox/') ||
    pathname === '/inbox' ||
    pathname.startsWith('/inbox/');

  return (
    <div className="flex min-h-dvh overflow-x-hidden">
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 border-r bg-sidebar lg:block">
        <SidebarBody onFeedback={openFeedback} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-card/95 px-2 backdrop-blur supports-[backdrop-filter]:bg-card/80 lg:px-6">
          <Sheet open={navOpen} onOpenChange={setNavOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-label={t.nav.openNavigation}
                onClick={(e) => {
                  // Drop focus before the sheet marks the background aria-hidden.
                  e.currentTarget.blur();
                }}
              >
                <MenuIcon aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              className="bg-sidebar"
              onCloseAutoFocus={(e) => {
                if (handOffFocusRef.current) {
                  e.preventDefault();
                  handOffFocusRef.current = false;
                }
              }}
            >
              <SheetTitle className="sr-only">{t.nav.navigation}</SheetTitle>
              <SheetDescription className="sr-only">{t.nav.navigationDescription}</SheetDescription>
              <SidebarBody
                onNavigate={() => {
                  setNavOpen(false);
                }}
                onFeedback={openFeedback}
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
          <LocaleSwitcher />
          <ThemeToggle />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              logout.mutate();
            }}
            disabled={logout.isPending}
            aria-label={t.nav.signOut}
            className="min-w-11"
          >
            {logout.isPending ? (
              <Loader2Icon className="animate-spin" aria-hidden="true" />
            ) : (
              <LogOutIcon aria-hidden="true" />
            )}
            <span className="hidden md:inline">{t.nav.signOut}</span>
          </Button>
        </header>

        <BillingBanner />

        <main
          className={cn(
            'min-w-0 flex-1',
            fullBleed ? 'md:px-6 md:py-4' : 'px-4 py-6 md:px-8 md:py-8',
          )}
        >
          {children}
        </main>
      </div>
      <FeedbackDialog open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </div>
  );
}
