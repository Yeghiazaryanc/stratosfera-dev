'use client';

import type { IndexingStatus } from '@stratosfera/shared';
import { AlertCircleIcon, CheckCircle2Icon, ClockIcon, Loader2Icon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n/context';

const STATUS = {
  PENDING: { label: 'statusPending', variant: 'muted', icon: ClockIcon, spin: false },
  INDEXING: { label: 'statusIndexing', variant: 'info', icon: Loader2Icon, spin: true },
  READY: { label: 'statusReady', variant: 'success', icon: CheckCircle2Icon, spin: false },
  FAILED: { label: 'statusFailed', variant: 'danger', icon: AlertCircleIcon, spin: false },
} as const satisfies Record<
  IndexingStatus,
  {
    label: 'statusPending' | 'statusIndexing' | 'statusReady' | 'statusFailed';
    variant: 'muted' | 'info' | 'success' | 'danger';
    icon: unknown;
    spin: boolean;
  }
>;

export function StatusPill({
  status,
  errorMessage,
}: {
  status: IndexingStatus;
  errorMessage: string | null;
}) {
  const { t } = useI18n();
  const { label: labelKey, variant, icon: Icon, spin } = STATUS[status];
  // READY + error: a background re-index failed; the previous chunks keep serving.
  const stale = status === 'READY' && errorMessage !== null;
  const label = stale ? t.knowledge.statusStale : t.knowledge[labelKey];
  const pill = (
    <Badge variant={stale ? 'warning' : variant}>
      {stale ? (
        <AlertCircleIcon aria-hidden="true" />
      ) : (
        <Icon className={spin ? 'animate-spin' : undefined} aria-hidden="true" />
      )}
      {label}
    </Badge>
  );
  if ((status !== 'FAILED' && !stale) || errorMessage === null) return pill;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-0"
          aria-label={`${label}: ${errorMessage}`}
        >
          {pill}
        </button>
      </TooltipTrigger>
      <TooltipContent>{errorMessage}</TooltipContent>
    </Tooltip>
  );
}
