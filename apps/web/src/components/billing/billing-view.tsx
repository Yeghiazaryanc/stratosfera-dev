'use client';

import type {
  BillingSummaryResponse,
  CheckoutResponse,
  PlanTier,
  SubscriptionStatus,
} from '@stratosfera/shared';
import {
  CheckIcon,
  CreditCardIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  Loader2Icon,
  PauseCircleIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, PageHeader } from '@/components/async-states';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useBilling,
  useCancelSubscription,
  useCheckout,
  usePortal,
  useRefreshBilling,
} from '@/hooks/use-billing';
import { useCanManage } from '@/hooks/use-session';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatIsoDate, formatMoney, formatNumber } from '@/lib/i18n/number';
import { cn } from '@/lib/utils';
import { openPaddleCheckout } from './paddle-js';

type Plan = BillingSummaryResponse['plans'][number];

const STATUS_VARIANT: Readonly<
  Record<SubscriptionStatus, 'success' | 'info' | 'warning' | 'danger' | 'muted'>
> = {
  TRIALING: 'info',
  ACTIVE: 'success',
  PAST_DUE: 'warning',
  CANCELED: 'danger',
  EXPIRED: 'danger',
};

function useDate() {
  const { locale } = useI18n();
  return (iso: string) => formatIsoDate(locale, iso.slice(0, 10));
}

function UsageMeter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const { t, locale } = useI18n();
  const pct = limit === 0 ? 0 : (used / limit) * 100;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 font-medium tabular-nums">
          {fmt(t.billing.usageValue, {
            used: formatNumber(locale, used),
            limit: formatNumber(locale, limit),
          })}
        </span>
      </div>
      <Progress
        value={pct}
        aria-label={label}
        className={cn(
          pct >= 100 && '[&>div]:bg-destructive',
          pct >= 80 && pct < 100 && '[&>div]:bg-warning',
        )}
      />
    </div>
  );
}

function StatusCard({ billing }: { billing: BillingSummaryResponse }) {
  const { t, locale } = useI18n();
  const date = useDate();
  const plan = billing.plans.find((p) => p.id === billing.plan);
  const { usage } = billing;

  let periodLine: string | null = null;
  if (billing.status === 'TRIALING' && billing.trialEndsAt !== null) {
    periodLine = fmt(t.billing.trialEnds, { date: date(billing.trialEndsAt) });
  } else if (billing.status === 'EXPIRED' && billing.trialEndsAt !== null) {
    periodLine = fmt(t.billing.trialEnded, { date: date(billing.trialEndsAt) });
  } else if (billing.cancelAtPeriodEnd) {
    periodLine =
      billing.currentPeriodEnd === null
        ? t.billing.cancelScheduledNoDate
        : fmt(t.billing.endsOn, { date: date(billing.currentPeriodEnd) });
  } else if (billing.status === 'ACTIVE' && billing.currentPeriodEnd !== null) {
    periodLine = fmt(t.billing.renewsOn, { date: date(billing.currentPeriodEnd) });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <CardDescription>{t.billing.currentPlan}</CardDescription>
            <CardTitle className="text-xl">{t.landing.pricing.tiers[billing.plan].name}</CardTitle>
          </div>
          <Badge variant={STATUS_VARIANT[billing.status]}>{t.billing.status[billing.status]}</Badge>
        </div>
        {plan !== undefined && (
          <p className="text-sm text-muted-foreground">
            {fmt(t.billing.perMonth, { price: formatMoney(locale, plan.priceUsd, 'USD') })}
          </p>
        )}
        {periodLine !== null && <p className="text-sm">{periodLine}</p>}
      </CardHeader>
      <CardContent className="grid gap-4">
        {billing.aiPausedReason !== null && (
          <div
            role="status"
            className="flex gap-2 rounded-md border border-destructive/30 bg-danger-soft p-3 text-sm text-danger-soft-foreground"
          >
            <PauseCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>
              {billing.aiPausedReason === 'quota_exceeded'
                ? t.billing.pausedQuota
                : t.billing.pausedInactive}
            </p>
          </div>
        )}
        <UsageMeter
          label={t.billing.aiReplies}
          used={usage.aiRepliesUsed}
          limit={usage.aiRepliesLimit}
        />
        {usage.voiceRepliesLimit > 0 ? (
          <UsageMeter
            label={t.billing.voiceReplies}
            used={usage.voiceRepliesUsed}
            limit={usage.voiceRepliesLimit}
          />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">{t.billing.voiceReplies}</span>
            <Badge variant="muted">{t.billing.vipFeature}</Badge>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {fmt(t.billing.resetsOn, { date: date(usage.periodEnd) })}
        </p>
      </CardContent>
    </Card>
  );
}

function PlanFeatures({ plan }: { plan: Plan }) {
  const { t, locale } = useI18n();
  const p = t.landing.pricing;
  const items = [
    fmt(p.aiReplies, { n: formatNumber(locale, plan.aiRepliesPerMonth) }),
    plan.voiceRepliesPerMonth > 0
      ? fmt(p.voiceReplies, { n: formatNumber(locale, plan.voiceRepliesPerMonth) })
      : p.noVoice,
    ...(plan.speechToTextIncluded ? [p.stt] : []),
    plan.calendars === null ? p.multiCalendar : p.oneCalendar,
    plan.channels.includes('WHATSAPP') ? p.instagramWhatsapp : p.instagram,
  ];
  return (
    <ul className="grid gap-2 text-sm">
      {items.map((item) => (
        <li key={item} className="flex gap-2">
          <CheckIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0">{item}</span>
        </li>
      ))}
    </ul>
  );
}

function PlanGrid({ billing, canManage }: { billing: BillingSummaryResponse; canManage: boolean }) {
  const { t, locale } = useI18n();
  const checkout = useCheckout();
  const refresh = useRefreshBilling();
  const [pendingPlan, setPendingPlan] = useState<PlanTier | null>(null);
  const busy = checkout.isPending || pendingPlan !== null;

  const finish = async (plan: PlanTier, result: CheckoutResponse) => {
    const name = t.landing.pricing.tiers[plan].name;
    if (result.kind === 'updated') {
      if (result.billing.plan === plan) toast.success(fmt(t.billing.switched, { plan: name }));
      else toast.info(t.billing.changeRequested);
      return;
    }
    const config = billing.paddleClientConfig;
    if (config === null) {
      toast.error(t.billing.checkoutUnavailable);
      return;
    }
    try {
      const completed = await openPaddleCheckout(config, result);
      if (completed) {
        toast.success(t.billing.checkoutComplete);
        await refresh();
      }
    } catch (err: unknown) {
      toast.error(t.billing.checkoutUnavailable, { description: errorMessage(err) });
    }
  };

  const choose = (plan: PlanTier) => {
    // Double-submit guard: one plan change (or overlay) at a time.
    if (busy || !canManage) return;
    setPendingPlan(plan);
    checkout.mutate(plan, {
      onSuccess: (result) => {
        // Keep the guard until the Paddle overlay (if any) is closed.
        void finish(plan, result).finally(() => {
          setPendingPlan(null);
        });
      },
      onError: (err) => {
        toast.error(t.common.couldNotSave, { description: errorMessage(err) });
        // Already paid, or changed in another tab: show the current plan.
        if (isApiError(err) && err.code === 'CONFLICT') void refresh();
        setPendingPlan(null);
      },
    });
  };

  return (
    <section aria-labelledby="plans-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 id="plans-heading" className="text-lg font-semibold">
          {t.billing.plansTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{t.billing.plansDescription}</p>
      </div>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-3">
        {billing.plans.map((plan) => {
          const isCurrent = plan.id === billing.plan;
          const name = t.landing.pricing.tiers[plan.id].name;
          return (
            <li key={plan.id} className="min-w-0">
              <Card
                className={cn(
                  'flex h-full flex-col',
                  isCurrent && 'border-primary ring-1 ring-primary',
                )}
              >
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>{name}</CardTitle>
                    {isCurrent ? (
                      <Badge variant="success">{t.billing.current}</Badge>
                    ) : plan.highlighted ? (
                      <Badge variant="info">{t.landing.pricing.mostPopular}</Badge>
                    ) : null}
                  </div>
                  <CardDescription>{t.landing.pricing.tiers[plan.id].tagline}</CardDescription>
                  <p className="pt-1">
                    <span className="text-3xl font-semibold tracking-tight">
                      {formatMoney(locale, plan.priceUsd, 'USD')}
                    </span>{' '}
                    <span className="text-sm text-muted-foreground">
                      {t.landing.pricing.perMonth}
                    </span>
                  </p>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-4">
                  <PlanFeatures plan={plan} />
                  <Button
                    className="mt-auto w-full"
                    variant={isCurrent ? 'outline' : plan.highlighted ? 'default' : 'outline'}
                    disabled={isCurrent || busy || !canManage}
                    aria-busy={pendingPlan === plan.id}
                    onClick={() => {
                      choose(plan.id);
                    }}
                  >
                    {pendingPlan === plan.id && (
                      <Loader2Icon className="animate-spin" aria-hidden="true" />
                    )}
                    {isCurrent
                      ? t.billing.current
                      : pendingPlan === plan.id
                        ? t.billing.working
                        : fmt(t.billing.choose, { plan: name })}
                  </Button>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
      {!canManage && <p className="text-sm text-muted-foreground">{t.billing.managersOnly}</p>}
    </section>
  );
}

function ManageCard({ billing }: { billing: BillingSummaryResponse }) {
  const { t } = useI18n();
  const portal = usePortal();
  const cancel = useCancelSubscription();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const canCancel =
    billing.hasPaddleSubscription &&
    !billing.cancelAtPeriodEnd &&
    (billing.status === 'ACTIVE' || billing.status === 'PAST_DUE');
  const showPortal = billing.billingMode === 'paddle' && billing.hasPaddleSubscription;
  if (!canCancel && !showPortal) return null;

  const openPortal = () => {
    if (portal.isPending) return;
    portal.mutate(undefined, {
      onSuccess: ({ url }) => {
        if (url === null) toast.info(t.billing.portalDemo);
        else window.location.assign(url);
      },
      onError: (err) => {
        toast.error(t.common.somethingWrong, { description: errorMessage(err) });
      },
    });
  };

  const confirmCancel = () => {
    if (cancel.isPending) return;
    cancel.mutate(undefined, {
      onSuccess: () => {
        setConfirmOpen(false);
        toast.success(t.billing.cancelScheduled);
      },
      onError: (err) => {
        toast.error(t.common.couldNotSave, { description: errorMessage(err) });
      },
    });
  };

  return (
    <Card className="gap-0 py-0 md:py-0">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium">{t.billing.manageTitle}</p>
          <p className="text-sm text-muted-foreground">{t.billing.manageDescription}</p>
        </div>
        <div className="flex flex-col gap-2 sm:shrink-0 sm:flex-row">
          {showPortal && (
            <Button
              variant="outline"
              size="sm"
              className="w-full sm:w-auto"
              disabled={portal.isPending}
              onClick={openPortal}
            >
              {portal.isPending ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <ExternalLinkIcon aria-hidden="true" />
              )}
              {t.billing.manage}
            </Button>
          )}
          {canCancel && (
            <Button
              variant="outline"
              size="sm"
              className="w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive sm:w-auto"
              onClick={() => {
                setConfirmOpen(true);
              }}
            >
              {t.billing.cancel}
            </Button>
          )}
        </div>
      </div>
      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!cancel.isPending) setConfirmOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.billing.cancelTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.billing.cancelDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancel.isPending}>{t.billing.keep}</AlertDialogCancel>
            <Button variant="destructive" disabled={cancel.isPending} onClick={confirmCancel}>
              {cancel.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {cancel.isPending ? t.billing.working : t.billing.confirmCancel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function BillingSkeleton() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <Skeleton className="h-56 w-full" />
      <div className="grid gap-4 md:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-80 w-full" />
        ))}
      </div>
    </div>
  );
}

export function BillingView() {
  const { t } = useI18n();
  const billing = useBilling();
  const canManage = useCanManage();

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-6">
      <PageHeader
        title={t.billing.title}
        description={t.billing.description}
        actions={
          billing.data?.billingMode === 'mock' ? (
            <Badge variant="info" className="gap-1">
              <FlaskConicalIcon className="size-3" aria-hidden="true" />
              {t.billing.demoMode}
            </Badge>
          ) : (
            <CreditCardIcon className="size-5 text-muted-foreground" aria-hidden="true" />
          )
        }
      />
      {billing.isPending ? (
        <BillingSkeleton />
      ) : billing.isError ? (
        <ErrorState
          error={billing.error}
          title={t.billing.loadError}
          onRetry={() => {
            void billing.refetch();
          }}
          retrying={billing.isFetching}
        />
      ) : (
        <>
          {billing.data.billingMode === 'mock' && (
            <p className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
              {t.billing.demoModeNote}
            </p>
          )}
          <StatusCard billing={billing.data} />
          <PlanGrid billing={billing.data} canManage={canManage} />
          {canManage && <ManageCard billing={billing.data} />}
        </>
      )}
    </div>
  );
}
