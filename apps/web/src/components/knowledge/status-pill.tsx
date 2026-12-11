'use client';

import type { IndexingStatus } from '@stratosfera/shared';
import { AlertCircleIcon, CheckCircle2Icon, ClockIcon, Loader2Icon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

const STATUS = {
  PENDING: { label: 'Pending', variant: 'muted', icon: ClockIcon, spin: false },
  INDEXING: { label: 'Indexing', variant: 'info', icon: Loader2Icon, spin: true },
  READY: { label: 'Ready', variant: 'success', icon: CheckCircle2Icon, spin: false },
  FAILED: { label: 'Failed', variant: 'danger', icon: AlertCircleIcon, spin: false },
} as const satisfies Record<
  IndexingStatus,
  { label: string; variant: 'muted' | 'info' | 'success' | 'danger'; icon: unknown; spin: boolean }
>;

export function StatusPill({
  status,
  errorMessage,
}: {
  status: IndexingStatus;
  errorMessage: string | null;
}) {
  const { label, variant, icon: Icon, spin } = STATUS[status];
  const pill = (
    <Badge variant={variant}>
      <Icon className={spin ? 'animate-spin' : undefined} aria-hidden="true" />
      {label}
    </Badge>
  );
  if (status !== 'FAILED' || errorMessage === null) return pill;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-0"
          aria-label={`Indexing failed: ${errorMessage}`}
        >
          {pill}
        </button>
      </TooltipTrigger>
      <TooltipContent>{errorMessage}</TooltipContent>
    </Tooltip>
  );
}
