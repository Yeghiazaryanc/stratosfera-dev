import type {
  BookingActionTelemetry,
  DetectedLanguage,
  KnowledgeCitation,
  MediaTelemetry,
  Telemetry,
} from '@stratosfera/shared';
import {
  ActivityIcon,
  BookOpenIcon,
  CalendarCheckIcon,
  EyeIcon,
  MoonIcon,
  SunIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatInteger, formatUsdMicros } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n/context';
import { formatDateTime } from '@/lib/i18n/date-format';

const LANGUAGE_LABEL: Readonly<Record<DetectedLanguage, string>> = {
  hy: 'Armenian',
  'hy-translit': 'Armenian (Latin translit)',
  ru: 'Russian',
  en: 'English',
  ar: 'Arabic',
  auto: 'Auto (mirrors the customer)',
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

export function KnowledgeCitations({ citations }: { citations: readonly KnowledgeCitation[] }) {
  return (
    <section aria-labelledby="citations-heading" className="space-y-2">
      <h3 id="citations-heading" className="flex items-center gap-2 text-sm font-semibold">
        <BookOpenIcon className="size-4 text-primary" aria-hidden="true" />
        Knowledge Base Citations
        <Badge variant={citations.length > 0 ? 'success' : 'muted'}>{citations.length}</Badge>
      </h3>
      {citations.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          No knowledge-base chunks were used for this reply.
        </p>
      ) : (
        <ol className="space-y-2">
          {citations.map((c, i) => (
            <li
              key={`${c.sourceId}-${String(c.chunkIndex)}`}
              className="min-w-0 rounded-lg border border-bubble-ai-border bg-bubble-ai p-3 text-bubble-ai-foreground"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 text-xs font-medium break-words">
                  <span className="text-muted-foreground">[{i + 1}]</span> {c.sourceTitle}
                </p>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                  {c.score.toFixed(4)}
                </span>
              </div>
              <p className="mt-1 line-clamp-4 text-xs break-words text-subtle-foreground">
                {c.snippet}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">chunk #{c.chunkIndex}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function TelemetryInspector({
  telemetry,
  embedded = false,
}: {
  telemetry: Telemetry | null;
  /** Rendered inside a host that already titles it (mobile Sheet): no card chrome, no header. */
  embedded?: boolean;
}) {
  const { t: tr } = useI18n();
  return (
    <Card
      className={cn('gap-4', embedded && 'gap-3 rounded-none border-0 py-2 shadow-none')}
      aria-live="polite"
    >
      {!embedded && (
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ActivityIcon className="size-4 text-primary" aria-hidden="true" />
            {tr.sandbox.inspectorCardTitle}
          </CardTitle>
          <CardDescription>{tr.sandbox.inspectorCardDescription}</CardDescription>
        </CardHeader>
      )}
      <CardContent>
        {telemetry === null ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {tr.sandbox.inspectorEmpty}
          </p>
        ) : (
          <TelemetryDetails telemetry={telemetry} />
        )}
      </CardContent>
    </Card>
  );
}

function BookingActionSummary({ action }: { action: BookingActionTelemetry }) {
  const { t, locale } = useI18n();
  const when = action.startAt === undefined ? null : formatDateTime(locale, action.startAt);
  return (
    <section
      aria-label={t.sandbox.telemetryBooking}
      className="min-w-0 space-y-1.5 rounded-lg border p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <CalendarCheckIcon className="size-4 text-primary" aria-hidden="true" />
        <span className="font-semibold">{t.sandbox.telemetryBooking}</span>
        <Badge variant={action.action === 'conflict' ? 'warning' : 'success'}>
          {t.sandbox.bookingActions[action.action]}
        </Badge>
      </div>
      {(action.serviceName !== undefined || action.resourceName !== undefined) && (
        <p className="break-words">
          {[action.serviceName, action.resourceName].filter((v) => v !== undefined).join(' · ')}
        </p>
      )}
      {when !== null && <p className="text-muted-foreground tabular-nums">{when}</p>}
      {action.calendarSynced !== undefined && (
        <p className="text-xs text-muted-foreground">
          {action.calendarSynced ? t.sandbox.calendarSynced : t.sandbox.calendarNotSynced}
        </p>
      )}
    </section>
  );
}

/** Vision / STT / TTS details of a photo or voice-note turn. */
function MediaSummary({ media }: { media: MediaTelemetry }) {
  const { t } = useI18n();
  const understood = media.inputType === 'AUDIO' ? media.transcript : media.visionSummary;
  return (
    <section
      aria-label={t.sandbox.telemetryMedia}
      className="min-w-0 space-y-2 rounded-lg border p-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <EyeIcon className="size-4 text-primary" aria-hidden="true" />
        <span className="font-semibold">{t.sandbox.telemetryMedia}</span>
        {media.inputType !== undefined && (
          <Badge variant="secondary">
            {media.inputType === 'AUDIO' ? t.sandbox.mediaAudio : t.sandbox.mediaImage}
          </Badge>
        )}
        {media.providerMode !== undefined && (
          <Badge variant="outline">
            {t.sandbox.mediaProvider}: {media.providerMode}
          </Badge>
        )}
      </div>
      {understood !== undefined && (
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs text-muted-foreground">
            {media.inputType === 'AUDIO' ? t.sandbox.mediaTranscript : t.sandbox.mediaVision}
          </p>
          <p className="text-xs break-words whitespace-pre-wrap">{understood}</p>
        </div>
      )}
      {media.voiceReplyGenerated !== undefined && (
        <p className="text-xs text-muted-foreground">
          {t.sandbox.mediaVoiceReply}: {media.voiceReplyGenerated ? t.sandbox.yes : t.sandbox.no}
        </p>
      )}
    </section>
  );
}

function TelemetryDetails({ telemetry: t }: { telemetry: Telemetry }) {
  const budgetPct =
    t.monthlyTokenBudget > 0
      ? Math.min(100, (t.monthTokensUsed / t.monthlyTokenBudget) * 100)
      : 100;
  return (
    <div className="space-y-4">
      <KnowledgeCitations citations={t.citations} />
      {t.bookingAction !== undefined && <BookingActionSummary action={t.bookingAction} />}
      {t.media !== undefined && <MediaSummary media={t.media} />}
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
