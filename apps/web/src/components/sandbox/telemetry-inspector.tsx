import type { DetectedLanguage, Telemetry } from '@stratosfera/shared';
import { ActivityIcon, MoonIcon, SunIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatInteger, formatUsdMicros } from '@/lib/format';

const LANGUAGE_LABEL: Readonly<Record<DetectedLanguage, string>> = {
  hy: 'Armenian',
  'hy-translit': 'Armenian (Latin translit)',
  ru: 'Russian',
  en: 'English',
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

export function TelemetryInspector({ telemetry }: { telemetry: Telemetry | null }) {
  return (
    <Card className="gap-4" aria-live="polite">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ActivityIcon className="size-4 text-primary" aria-hidden="true" />
          AI Telemetry Inspector
        </CardTitle>
        <CardDescription>Live metrics for the last AI reply.</CardDescription>
      </CardHeader>
      <CardContent>
        {telemetry === null ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            Send a test message to see provider, latency, tokens and cost.
          </p>
        ) : (
          <TelemetryDetails telemetry={telemetry} />
        )}
      </CardContent>
    </Card>
  );
}

function TelemetryDetails({ telemetry: t }: { telemetry: Telemetry }) {
  const budgetPct =
    t.monthlyTokenBudget > 0
      ? Math.min(100, (t.monthTokensUsed / t.monthlyTokenBudget) * 100)
      : 100;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1.5">
        <Badge variant={t.provider === 'openai' ? 'default' : 'secondary'}>
          {t.provider === 'none'
            ? 'No LLM call'
            : t.provider === 'mock'
              ? 'Mock provider'
              : 'OpenAI'}
        </Badge>
        {t.isAfterHours ? (
          <Badge variant="warning">
            <MoonIcon aria-hidden="true" /> After hours
          </Badge>
        ) : (
          <Badge variant="success">
            <SunIcon aria-hidden="true" /> Working hours
          </Badge>
        )}
        {t.mediaFallback && <Badge variant="outline">Media fallback</Badge>}
      </div>
      <dl className="divide-y">
        <Row label="Model">{t.model}</Row>
        <Row label="Latency">{formatInteger(t.latencyMs)} ms</Row>
        <Row label="Prompt tokens">{formatInteger(t.promptTokens)}</Row>
        <Row label="Completion tokens">{formatInteger(t.completionTokens)}</Row>
        <Row label="Total tokens">{formatInteger(t.totalTokens)}</Row>
        <Row label="Estimated cost">{formatUsdMicros(t.estimatedCostUsdMicros)}</Row>
        <Row label="Detected language">{LANGUAGE_LABEL[t.detectedLanguage]}</Row>
      </dl>
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>Monthly token budget</span>
          <span className="tabular-nums">
            {formatInteger(t.monthTokensUsed)} / {formatInteger(t.monthlyTokenBudget)}
          </span>
        </div>
        <div
          className="h-2 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Monthly token budget used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(budgetPct)}
        >
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${String(budgetPct)}%` }}
          />
        </div>
      </div>
      <p className="font-mono text-[11px] break-all text-muted-foreground">
        correlation-id: {t.correlationId}
      </p>
    </div>
  );
}
