'use client';

import {
  AMD_PER_USD,
  DEFAULT_ROI_INPUT,
  ROI_CURRENCIES,
  type RoiCurrency,
  type RoiInput,
  calculateRoi,
  convertRoiCurrency,
} from '@stratosfera/shared';
import { CalculatorIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatMoney, formatNumber } from '@/lib/i18n/number';
import { cn } from '@/lib/utils';

interface SliderSpec {
  key: 'monthlyInquiries' | 'afterHoursPct' | 'avgValue' | 'conversionPct';
  min: number;
  max: number;
  step: number;
  /** Upper bound for the typed value (may exceed the slider range). */
  inputMax: number;
  suffix?: string;
}

function sliderSpecs(currency: RoiCurrency): readonly SliderSpec[] {
  return [
    { key: 'monthlyInquiries', min: 0, max: 5_000, step: 10, inputMax: 20_000 },
    { key: 'afterHoursPct', min: 0, max: 100, step: 1, inputMax: 100, suffix: '%' },
    currency === 'USD'
      ? { key: 'avgValue', min: 0, max: 500, step: 1, inputMax: 100_000, suffix: '$' }
      : { key: 'avgValue', min: 0, max: 200_000, step: 500, inputMax: 50_000_000, suffix: '֏' },
    { key: 'conversionPct', min: 0, max: 100, step: 1, inputMax: 100, suffix: '%' },
  ];
}

function clampInput(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(value, max);
}

/**
 * Interactive ROI estimate (landing page + dashboard). Pure client state;
 * the maths lives in `calculateRoi` (packages/shared) and is unit-tested.
 */
export function RoiCalculator({
  className,
  compact = false,
}: {
  className?: string;
  /** Single-column layout for narrow containers (dashboard card). */
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const idPrefix = useId();
  const [input, setInput] = useState<RoiInput>(DEFAULT_ROI_INPUT);
  const result = calculateRoi(input);

  const money = (amount: number, currency: RoiCurrency) => formatMoney(locale, amount, currency);
  const otherCurrency: RoiCurrency = input.currency === 'USD' ? 'AMD' : 'USD';

  const setCurrency = (currency: RoiCurrency) => {
    if (currency === input.currency) return;
    const converted = convertRoiCurrency(input.avgValue, input.currency, currency);
    const rounded = currency === 'AMD' ? Math.round(converted / 500) * 500 : Math.round(converted);
    setInput({ ...input, currency, avgValue: rounded });
  };

  const labels: Readonly<Record<SliderSpec['key'], string>> = {
    monthlyInquiries: t.roi.monthlyInquiries,
    afterHoursPct: t.roi.afterHoursPct,
    avgValue: t.roi.avgValue,
    conversionPct: t.roi.conversionPct,
  };

  return (
    <div
      className={cn(
        'grid min-w-0 gap-6',
        !compact && 'lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]',
        className,
      )}
    >
      <div className="min-w-0 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-sm font-semibold">
            <CalculatorIcon className="size-4 text-primary" aria-hidden="true" />
            {t.roi.title}
          </span>
          <div
            role="group"
            aria-label={t.roi.currency}
            className="inline-flex rounded-lg border bg-muted p-0.5"
          >
            {ROI_CURRENCIES.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={input.currency === c}
                onClick={() => {
                  setCurrency(c);
                }}
                className={cn(
                  'min-h-11 min-w-14 rounded-md px-3 text-xs font-semibold transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-8',
                  input.currency === c
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {c}
              </button>
            ))}
          </div>
        </div>

        {sliderSpecs(input.currency).map((spec) => {
          const id = `${idPrefix}-${spec.key}`;
          const value = input[spec.key];
          return (
            <div key={spec.key} className="min-w-0 space-y-1.5">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={id} className="min-w-0 text-sm font-medium">
                  {labels[spec.key]}
                </label>
                <div className="flex shrink-0 items-center gap-1">
                  <Input
                    id={id}
                    type="number"
                    inputMode="numeric"
                    min={spec.min}
                    max={spec.inputMax}
                    step={spec.step}
                    value={String(value)}
                    onChange={(e) => {
                      setInput({
                        ...input,
                        [spec.key]: clampInput(e.target.valueAsNumber, spec.inputMax),
                      });
                    }}
                    className="w-28 text-right tabular-nums"
                  />
                  {spec.suffix !== undefined && (
                    <span className="w-4 text-sm text-muted-foreground" aria-hidden="true">
                      {spec.suffix}
                    </span>
                  )}
                </div>
              </div>
              <input
                type="range"
                aria-label={labels[spec.key]}
                min={spec.min}
                max={spec.max}
                step={spec.step}
                value={Math.min(value, spec.max)}
                onChange={(e) => {
                  setInput({ ...input, [spec.key]: e.target.valueAsNumber });
                }}
                className="h-11 w-full min-w-0 cursor-pointer accent-primary md:h-6"
              />
            </div>
          );
        })}
      </div>

      <div
        className="flex min-w-0 flex-col justify-between gap-4 rounded-xl border border-bubble-ai-border bg-bubble-ai p-4 text-bubble-ai-foreground md:p-5"
        aria-live="polite"
      >
        <Badge variant="success" className="w-fit">
          {t.roi.estimateBadge}
        </Badge>
        <dl className="grid min-w-0 gap-4">
          <div className="min-w-0">
            <dt className="text-xs font-medium opacity-80">{t.roi.recoveredBookings}</dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {formatNumber(locale, result.recoveredBookings)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs font-medium opacity-80">{t.roi.revenueGained}</dt>
            <dd className="text-2xl font-semibold break-words tabular-nums md:text-3xl">
              {money(result.revenue, input.currency)}
            </dd>
            <dd className="text-xs opacity-80 tabular-nums">
              ≈{' '}
              {money(
                otherCurrency === 'AMD' ? result.revenueAmd : result.revenueUsd,
                otherCurrency,
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs font-medium opacity-80">
              {fmt(t.roi.roiMultiple, { price: result.planPriceUsd })}
            </dt>
            <dd className="text-2xl font-semibold tabular-nums">
              {fmt(t.roi.roiValue, { x: formatNumber(locale, result.roiMultiple, 1) })}
            </dd>
          </div>
        </dl>
        <p className="text-xs opacity-80">
          {fmt(t.roi.disclaimer, { rate: formatNumber(locale, AMD_PER_USD) })}
        </p>
      </div>
    </div>
  );
}
