'use client';

import {
  CURRENCY_DECIMALS,
  type DashboardSummaryResponse,
  type OnboardingTourTarget,
  PLAN_TIERS,
} from '@stratosfera/shared';
import {
  ArrowRightIcon,
  CalendarCheckIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleIcon,
  LayoutTemplateIcon,
  MessagesSquareIcon,
  MoonStarIcon,
  SparklesIcon,
  TrendingUpIcon,
} from 'lucide-react';
import type { Route } from 'next';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { ErrorState, PageHeader } from '@/components/async-states';
import { RoiCalculator } from '@/components/roi/roi-calculator';
import { VoiceConcierge } from '@/components/onboarding/voice-concierge';
import { LiveChatPanel } from '@/components/sandbox/live-chat-panel';
import { TemplateDialog } from '@/components/templates/template-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardSummary } from '@/hooks/use-dashboard';
import { useCompleteOnboarding, useOnboardingStatus } from '@/hooks/use-onboarding';
import { useCanManage } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatMoney, formatNumber } from '@/lib/i18n/number';
import { cn } from '@/lib/utils';

function minorToMajor(amountMinor: number, currency: DashboardSummaryResponse['currency']): number {
  return amountMinor / 10 ** CURRENCY_DECIMALS[currency];
}

function MetricCard({
  label,
  icon,
  children,
  className,
}: {
  label: string;
  icon: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('min-w-0 gap-3 py-4', className)}>
      <div className="flex min-w-0 items-center justify-between gap-2 px-4">
        <p className="min-w-0 truncate text-sm font-medium text-subtle-foreground">{label}</p>
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
          aria-hidden="true"
        >
          {icon}
        </span>
      </div>
      <div className="min-w-0 space-y-2 px-4">{children}</div>
    </Card>
  );
}

function LiveDot() {
  return (
    <span className="relative flex size-2.5" aria-hidden="true">
      <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
      <span className="relative inline-flex size-2.5 rounded-full bg-success" />
    </span>
  );
}

function AnalyticsSkeleton() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2" aria-busy="true">
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-36 w-full rounded-xl sm:col-span-2" />
      <Skeleton className="h-64 w-full rounded-xl sm:col-span-2" />
    </div>
  );
}

function Analytics({
  summary,
  onChooseTemplate,
  onReplayTour,
}: {
  summary: DashboardSummaryResponse;
  onChooseTemplate: () => void;
  onReplayTour: () => void;
}) {
  const { t, locale } = useI18n();
  const canManage = useCanManage();
  const [roiOpen, setRoiOpen] = useState(false);
  const { bookings, usage, onboarding } = summary;
  const revenue = formatMoney(
    locale,
    minorToMajor(bookings.estimatedRevenueMinor, summary.currency),
    summary.currency,
  );
  const usagePct =
    usage.messagesLimit === 0 ? 0 : (usage.messagesUsedThisMonth / usage.messagesLimit) * 100;

  const steps: readonly {
    done: boolean;
    label: string;
    href: Route;
    tour?: OnboardingTourTarget;
  }[] = [
    {
      done: onboarding.hasAiConfig,
      label: t.dashboard.stepAiConfig,
      href: '/ai-config',
      tour: 'tone-chat',
    },
    { done: onboarding.hasServices, label: t.dashboard.stepServices, href: '/services' },
    {
      done: onboarding.hasKnowledge,
      label: t.dashboard.stepKnowledge,
      href: '/knowledge',
      tour: 'url-import',
    },
    {
      done: summary.channels.googleCalendarConnected,
      label: t.dashboard.stepCalendar,
      href: '/bookings',
      tour: 'calendar',
    },
    { done: onboarding.hasTestedSandbox, label: t.dashboard.stepSandbox, href: '/sandbox' },
  ];
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
      <MetricCard
        label={summary.aiActive ? t.dashboard.aiActiveLabel : t.dashboard.aiInactiveLabel}
        icon={<MoonStarIcon className="size-4" />}
      >
        <div className="flex items-center gap-2">
          <span className="text-3xl font-semibold tracking-tight">{t.dashboard.aiActiveValue}</span>
          {summary.aiActive && <LiveDot />}
        </div>
        <p className="text-xs text-muted-foreground">{t.dashboard.aiActiveNote}</p>
        <div className="space-y-1 pt-1">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="truncate">{t.dashboard.usageLabel}</span>
            <span className="shrink-0 tabular-nums">
              {fmt(t.dashboard.usageValue, {
                used: formatNumber(locale, usage.messagesUsedThisMonth),
                limit: formatNumber(locale, usage.messagesLimit),
              })}
            </span>
          </div>
          <Progress value={usagePct} aria-label={t.dashboard.usageLabel} />
          <p className="text-[11px] text-muted-foreground">
            {fmt(
              summary.subscription.status === 'TRIALING'
                ? t.dashboard.planTrial
                : t.dashboard.planActive,
              { plan: t.landing.pricing.tiers[usage.planTier].name },
            )}{' '}
            · {formatMoney(locale, PLAN_TIERS[usage.planTier].priceUsd, 'USD')}
            {t.common.perMonth} ·{' '}
            <Link href="/billing" className="font-medium text-primary hover:underline">
              {t.dashboard.managePlan}
            </Link>
          </p>
        </div>
      </MetricCard>

      <MetricCard
        label={t.dashboard.appointmentsLabel}
        icon={<CalendarCheckIcon className="size-4" />}
      >
        <p className="text-3xl font-semibold tracking-tight tabular-nums">
          {formatNumber(locale, bookings.totalThisMonth)}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="success" className="gap-1">
            <MoonStarIcon aria-hidden="true" />
            {fmt(t.dashboard.afterHoursPill, {
              n: formatNumber(locale, bookings.afterHoursThisMonth),
            })}
          </Badge>
          {!summary.channels.googleCalendarConnected && (
            <Badge variant="muted">{t.dashboard.calendarPhase}</Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {fmt(t.dashboard.knowledgeStat, {
            sources: formatNumber(locale, summary.knowledgeSourcesReady),
            chunks: formatNumber(locale, summary.knowledgeChunksCount),
          })}
        </p>
      </MetricCard>

      <MetricCard
        label={t.dashboard.revenueLabel}
        icon={<TrendingUpIcon className="size-4" />}
        className="sm:col-span-2"
      >
        <p className="text-3xl font-semibold tracking-tight break-words tabular-nums">{revenue}</p>
        <p className="text-xs text-muted-foreground">
          {bookings.totalThisMonth === 0
            ? t.dashboard.revenueEmpty
            : summary.averageServicePriceMinor !== null
              ? fmt(t.dashboard.servicesStat, {
                  n: formatNumber(locale, summary.servicesCount),
                  price: formatMoney(
                    locale,
                    minorToMajor(summary.averageServicePriceMinor, summary.currency),
                    summary.currency,
                  ),
                })
              : null}
        </p>
        <div className="border-t pt-2">
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2 min-h-11 md:min-h-8"
            aria-expanded={roiOpen}
            aria-controls="dashboard-roi"
            onClick={() => {
              setRoiOpen((v) => !v);
            }}
          >
            <span className="font-semibold">{t.dashboard.roiTracker}</span>
            <span className="text-muted-foreground">
              · {roiOpen ? t.dashboard.hideEstimator : t.dashboard.showEstimator}
            </span>
            <ChevronDownIcon
              className={cn('transition-transform', roiOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </Button>
          {roiOpen && (
            <div id="dashboard-roi" className="pt-3">
              <RoiCalculator compact />
            </div>
          )}
        </div>
      </MetricCard>

      <Card className="min-w-0 gap-4 sm:col-span-2">
        <CardHeader>
          <CardTitle className="text-base">{t.dashboard.quickStartTitle}</CardTitle>
          <CardDescription>
            {fmt(t.dashboard.quickStartSubtitle, { done: doneCount, total: steps.length })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Progress
            value={(doneCount / steps.length) * 100}
            aria-label={t.dashboard.quickStartTitle}
          />
          <ol className="space-y-1">
            {steps.map((step) => (
              <li key={step.href} data-tour={step.tour}>
                <Link
                  href={step.href}
                  className="flex min-h-11 min-w-0 items-center gap-3 rounded-md px-2 text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-9"
                >
                  {step.done ? (
                    <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden="true" />
                  ) : (
                    <CircleIcon
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    className={cn(
                      'min-w-0 flex-1 break-words',
                      step.done && 'text-muted-foreground line-through',
                    )}
                  >
                    {step.label}
                  </span>
                  <ArrowRightIcon
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
            <li
              data-tour="channels"
              className="flex min-h-11 min-w-0 items-center gap-3 rounded-md px-2 text-sm text-muted-foreground md:min-h-9"
            >
              <MessagesSquareIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">{t.dashboard.stepChannels}</span>
              <Badge variant="outline" className="shrink-0">
                {t.dashboard.comingSoon}
              </Badge>
            </li>
          </ol>
          <Button variant="ghost" size="sm" className="w-full sm:w-auto" onClick={onReplayTour}>
            <SparklesIcon aria-hidden="true" />
            {t.dashboard.replayTour}
          </Button>
          <div className="space-y-2 rounded-lg border border-dashed p-3">
            {canManage ? (
              <Button className="w-full sm:w-auto" onClick={onChooseTemplate}>
                <LayoutTemplateIcon aria-hidden="true" />
                {t.dashboard.chooseTemplate}
              </Button>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {canManage ? t.dashboard.templateHint : t.templates.managersOnly}
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export function OverviewView() {
  const { t } = useI18n();
  const summary = useDashboardSummary();
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const onboardingStatus = useOnboardingStatus();
  const completeOnboarding = useCompleteOnboarding();
  const [tourReplay, setTourReplay] = useState(false);
  const [tourDismissed, setTourDismissed] = useState(false);
  // Derived (no effect): auto-open once for users who never finished it, only
  // after the summary rendered so every [data-tour] target is in the DOM.
  const tourOpen =
    tourReplay ||
    (summary.isSuccess && onboardingStatus.data?.completed === false && !tourDismissed);

  const finishTour = () => {
    setTourReplay(false);
    setTourDismissed(true);
    if (onboardingStatus.data?.completed !== true && !completeOnboarding.isPending) {
      completeOnboarding.mutate();
    }
  };

  return (
    <div className="max-w-full min-w-0 space-y-6 overflow-x-hidden">
      <PageHeader title={t.dashboard.title} description={t.dashboard.subtitle} />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section aria-labelledby="analytics-heading" className="min-w-0 space-y-3">
          <h2 id="analytics-heading" className="text-sm font-semibold text-subtle-foreground">
            {t.dashboard.analyticsHeading}
          </h2>
          {summary.isPending ? (
            <AnalyticsSkeleton />
          ) : summary.isError ? (
            <ErrorState
              error={summary.error}
              onRetry={() => void summary.refetch()}
              retrying={summary.isFetching}
              title={t.dashboard.loadError}
            />
          ) : (
            <Analytics
              summary={summary.data}
              onChooseTemplate={() => {
                setTemplatesOpen(true);
              }}
              onReplayTour={() => {
                setTourReplay(true);
              }}
            />
          )}
        </section>

        <section aria-labelledby="live-chat-heading" className="min-w-0 space-y-3">
          <h2 id="live-chat-heading" className="text-sm font-semibold text-subtle-foreground">
            {t.dashboard.liveChatHeading}
          </h2>
          <div className="h-[520px] max-w-full min-w-0 overflow-x-hidden lg:sticky lg:top-20 lg:h-[640px]">
            <LiveChatPanel
              footer={
                <Link
                  href="/sandbox"
                  className="flex min-h-11 items-center justify-center gap-1.5 border-t px-3 text-sm font-medium text-primary transition-colors hover:bg-accent md:min-h-10"
                >
                  {t.dashboard.openFullSandbox}
                  <ArrowRightIcon className="size-4" aria-hidden="true" />
                </Link>
              }
            />
          </div>
        </section>
      </div>

      <TemplateDialog open={templatesOpen} onOpenChange={setTemplatesOpen} />
      {tourOpen && <VoiceConcierge onFinish={finishTour} />}
    </div>
  );
}
