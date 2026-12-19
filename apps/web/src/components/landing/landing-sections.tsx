'use client';

import { CATEGORY_LIST, PLAN_TIER_LIST, type PlanTierSpec, TRIAL_DAYS } from '@stratosfera/shared';
import {
  ArrowRightIcon,
  BookOpenIcon,
  BotIcon,
  CalendarCheckIcon,
  CheckIcon,
  LanguagesIcon,
  MoonStarIcon,
  ShieldCheckIcon,
  TrendingUpIcon,
  UsersIcon,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { RoiCalculator } from '@/components/roi/roi-calculator';
import { CATEGORY_ICONS } from '@/components/templates/industry-icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatMoney, formatNumber } from '@/lib/i18n/number';
import { cn } from '@/lib/utils';

function SectionHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mx-auto max-w-2xl space-y-3 text-center">
      <h2 className="text-2xl font-semibold tracking-tight text-balance break-words md:text-3xl">
        {title}
      </h2>
      <p className="text-pretty break-words text-subtle-foreground">{subtitle}</p>
    </div>
  );
}

function Section({
  id,
  children,
  className,
}: {
  id?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section id={id} className={cn('scroll-mt-20 px-4 py-16 md:py-24', className)}>
      <div className="mx-auto max-w-6xl min-w-0 space-y-10">{children}</div>
    </section>
  );
}

function DashboardPreview() {
  const { t, locale } = useI18n();
  const h = t.landing.hero;
  return (
    <div
      className="relative mx-auto w-full max-w-md min-w-0 rounded-2xl border bg-card p-4 shadow-xl shadow-primary/10 md:p-5"
      aria-hidden="true"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{h.previewTitle}</p>
        <Badge variant="success" className="gap-1.5">
          <span className="size-1.5 rounded-full bg-success" />
          {h.previewOnline}
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border bg-background p-3">
          <p className="text-xs text-muted-foreground">{h.previewBookings}</p>
          <p className="text-2xl font-semibold tabular-nums">{formatNumber(locale, 38)}</p>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-success-soft-foreground">
            <MoonStarIcon className="size-3" />
            +14 {h.previewAfterHours}
          </p>
        </div>
        <div className="rounded-xl border bg-background p-3">
          <p className="text-xs text-muted-foreground">{h.previewRevenue}</p>
          <p className="text-2xl font-semibold tabular-nums">{formatMoney(locale, 2850, 'USD')}</p>
          <p className="mt-1 flex items-center gap-1 text-[11px] text-success-soft-foreground">
            <TrendingUpIcon className="size-3" />
            +28%
          </p>
        </div>
      </div>
      <div className="mt-4 space-y-2 rounded-xl border bg-background p-3">
        <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-bubble-customer px-3 py-2 text-xs break-words text-bubble-customer-foreground">
          {h.previewCustomer}
        </p>
        <div className="flex items-end gap-2">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground">
            <BotIcon className="size-3.5" />
          </span>
          <p className="max-w-[85%] rounded-2xl rounded-bl-sm border border-bubble-ai-border bg-bubble-ai px-3 py-2 text-xs break-words text-bubble-ai-foreground">
            {h.previewAi}
          </p>
        </div>
      </div>
    </div>
  );
}

export function Hero() {
  const { t } = useI18n();
  const h = t.landing.hero;
  const badges = [
    { icon: CheckIcon, label: fmt(h.badgeTrial, { days: TRIAL_DAYS }) },
    { icon: ShieldCheckIcon, label: h.badgeNoDouble },
    { icon: LanguagesIcon, label: h.badgeLanguages },
  ];
  return (
    <section className="overflow-hidden bg-gradient-to-b from-accent to-background px-4 pt-12 pb-16 md:pt-20 md:pb-24">
      <div className="mx-auto grid max-w-6xl min-w-0 grid-cols-[minmax(0,1fr)] items-center gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6 text-center lg:text-left">
          <Badge variant="outline" className="mx-auto bg-card lg:mx-0">
            {h.eyebrow}
          </Badge>
          <h1 className="text-3xl font-semibold tracking-tight text-balance break-words sm:text-4xl md:text-5xl">
            {h.title}
          </h1>
          <p className="mx-auto max-w-xl text-base text-pretty break-words text-subtle-foreground md:text-lg lg:mx-0">
            {h.subtitle}
          </p>
          <div className="flex flex-col justify-center gap-3 sm:flex-row lg:justify-start">
            <Button asChild size="lg" className="min-h-11">
              <Link href="/register">
                {fmt(h.primaryCta, { days: TRIAL_DAYS })}
                <ArrowRightIcon aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="min-h-11 bg-card">
              <a href="#roi">{h.secondaryCta}</a>
            </Button>
          </div>
          <ul className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm text-subtle-foreground lg:justify-start">
            {badges.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-center gap-1.5">
                <Icon className="size-4 text-primary" aria-hidden="true" />
                {label}
              </li>
            ))}
          </ul>
        </div>
        <DashboardPreview />
      </div>
    </section>
  );
}

export function IndustriesSection() {
  const { t, locale } = useI18n();
  return (
    <Section id="industries">
      <SectionHeader title={t.landing.industries.title} subtitle={t.landing.industries.subtitle} />
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {CATEGORY_LIST.map((tpl) => {
          const Icon = CATEGORY_ICONS[tpl.key];
          return (
            <li key={tpl.key} className="min-w-0">
              <Card className="h-full gap-3 p-5">
                <span
                  className="flex size-11 items-center justify-center rounded-xl bg-accent text-accent-foreground"
                  aria-hidden="true"
                >
                  <Icon className="size-5" />
                </span>
                <h3 className="font-semibold break-words">{tpl.name[locale]}</h3>
                <p className="text-sm break-words text-muted-foreground">
                  {tpl.description[locale]}
                </p>
              </Card>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export function FeaturesSection() {
  const { t } = useI18n();
  const f = t.landing.features;
  const items = [
    { icon: LanguagesIcon, title: f.multilingualTitle, body: f.multilingualBody },
    { icon: BookOpenIcon, title: f.knowledgeTitle, body: f.knowledgeBody },
    { icon: CalendarCheckIcon, title: f.calendarTitle, body: f.calendarBody },
    { icon: UsersIcon, title: f.handoverTitle, body: f.handoverBody },
  ];
  return (
    <Section id="features" className="bg-card">
      <SectionHeader title={f.title} subtitle={f.subtitle} />
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
        {items.map(({ icon: Icon, title, body }) => (
          <li key={title} className="flex min-w-0 gap-4 rounded-2xl border bg-background p-5">
            <span
              className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground"
              aria-hidden="true"
            >
              <Icon className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <h3 className="font-semibold break-words">{title}</h3>
              <p className="text-sm break-words text-muted-foreground">{body}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function RoiSection() {
  const { t } = useI18n();
  return (
    <Section id="roi">
      <SectionHeader title={t.landing.roi.title} subtitle={t.landing.roi.subtitle} />
      <Card className="p-4 md:p-6">
        <RoiCalculator />
      </Card>
    </Section>
  );
}

function PlanFeatures({ plan }: { plan: PlanTierSpec }) {
  const { t, locale } = useI18n();
  const p = t.landing.pricing;
  const features = [
    fmt(p.aiReplies, { n: formatNumber(locale, plan.aiRepliesPerMonth) }),
    plan.voiceRepliesPerMonth > 0
      ? fmt(p.voiceReplies, { n: formatNumber(locale, plan.voiceRepliesPerMonth) })
      : p.noVoice,
    ...(plan.speechToTextIncluded ? [p.stt] : []),
    plan.calendars === null ? p.multiCalendar : p.oneCalendar,
    plan.channels.includes('WHATSAPP') ? p.instagramWhatsapp : p.instagram,
    p.knowledgeBase,
  ];
  return (
    <ul className="space-y-2 text-sm">
      {features.map((f) => (
        <li key={f} className="flex items-start gap-2">
          <CheckIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 break-words">{f}</span>
        </li>
      ))}
    </ul>
  );
}

export function PricingSection() {
  const { t, locale } = useI18n();
  const p = t.landing.pricing;
  return (
    <Section id="pricing" className="bg-card">
      <SectionHeader title={p.title} subtitle={fmt(p.subtitle, { days: TRIAL_DAYS })} />
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-3">
        {PLAN_TIER_LIST.map((plan) => {
          const copy = p.tiers[plan.id];
          return (
            <li key={plan.id} className="min-w-0">
              <div
                className={cn(
                  'relative flex h-full flex-col gap-5 rounded-2xl border bg-background p-6',
                  plan.highlighted &&
                    'border-primary shadow-lg shadow-primary/10 ring-1 ring-primary',
                )}
              >
                {plan.highlighted && (
                  <Badge className="absolute -top-3 left-6">{p.mostPopular}</Badge>
                )}
                <div className="space-y-1">
                  <h3 className="text-lg font-semibold">{copy.name}</h3>
                  <p className="text-sm text-muted-foreground">{copy.tagline}</p>
                </div>
                <p className="flex items-baseline gap-1">
                  <span className="text-4xl font-semibold tracking-tight">
                    {formatMoney(locale, plan.priceUsd, 'USD')}
                  </span>
                  <span className="text-sm text-muted-foreground">{p.perMonth}</span>
                </p>
                <PlanFeatures plan={plan} />
                <Button
                  asChild
                  variant={plan.highlighted ? 'default' : 'outline'}
                  className="mt-auto min-h-11 w-full"
                >
                  <Link href="/register">{p.cta}</Link>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="text-center text-xs text-muted-foreground">{p.fairUse}</p>
    </Section>
  );
}

export function CtaSection() {
  const { t } = useI18n();
  const c = t.landing.cta;
  return (
    <Section>
      <div className="rounded-3xl bg-primary px-6 py-12 text-center text-primary-foreground md:px-12">
        <h2 className="text-2xl font-semibold tracking-tight text-balance break-words md:text-3xl">
          {c.title}
        </h2>
        <p className="mx-auto mt-3 max-w-xl break-words opacity-90">{c.body}</p>
        <Button asChild size="lg" variant="secondary" className="mt-6 min-h-11">
          <Link href="/register">
            {c.button}
            <ArrowRightIcon aria-hidden="true" />
          </Link>
        </Button>
      </div>
    </Section>
  );
}
