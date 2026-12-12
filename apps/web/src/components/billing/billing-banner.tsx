'use client';

import { AlertTriangleIcon, ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useDashboardSummary } from '@/hooks/use-dashboard';
import { type BillingBannerState, billingBannerState } from '@/lib/billing-banner';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

function bannerText(state: BillingBannerState, t: Dictionary['billingBanner']): string {
  switch (state.kind) {
    case 'trialEnded':
      return t.trialEnded;
    case 'pastDue':
      return t.pastDue;
    case 'canceled':
      return t.canceled;
    case 'quota100':
      return t.quota100;
    case 'quota80':
      return fmt(t.quota80, { pct: state.pct });
    case 'trialEnding':
      if (state.days <= 0) return t.trialEndsToday;
      if (state.days === 1) return t.trialEndsTomorrow;
      return fmt(t.trialEndsIn, { days: state.days });
  }
}

/**
 * Compact, non-intrusive plan banner (trial ending / ended, quota 80 % / 100 %,
 * payment issues). Reads the cached dashboard summary — no extra request.
 */
export function BillingBanner() {
  const { t } = useI18n();
  const pathname = usePathname();
  const summary = useDashboardSummary({ staleTime: 60_000 });
  if (summary.data === undefined) return null;
  const { subscription, usage, generatedAt } = summary.data;
  const state = billingBannerState({
    status: subscription.status,
    trialEndsAt: subscription.trialEndsAt,
    aiPausedReason: subscription.aiPausedReason,
    used: usage.messagesUsedThisMonth,
    limit: usage.messagesLimit,
    now: generatedAt,
  });
  if (state === null) return null;
  const onBilling = pathname === '/billing';
  return (
    <div
      role="status"
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-sm lg:px-6',
        state.tone === 'danger'
          ? 'bg-danger-soft text-danger-soft-foreground'
          : 'bg-warning-soft text-warning-soft-foreground',
      )}
    >
      <AlertTriangleIcon className="size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">{bannerText(state, t.billingBanner)}</p>
      {!onBilling && (
        <Link
          href="/billing"
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-8"
        >
          {t.billingBanner.cta}
          <ArrowRightIcon className="size-3.5 rtl:rotate-180" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
