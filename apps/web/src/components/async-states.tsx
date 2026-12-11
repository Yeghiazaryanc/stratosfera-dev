'use client';

import { AlertTriangleIcon, InboxIcon, RotateCwIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

export function ErrorState({
  error,
  onRetry,
  retrying = false,
  title,
}: {
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  title?: string;
}) {
  const { t } = useI18n();
  const message = isApiError(error) ? error.message : t.common.somethingWrong;
  const correlationId = isApiError(error) ? error.correlationId : undefined;
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-danger-soft p-6 text-center md:p-8"
    >
      <AlertTriangleIcon className="size-6 text-destructive" aria-hidden="true" />
      <div className="space-y-1">
        <p className="font-medium">{title ?? t.common.couldNotLoad}</p>
        <p className="text-sm break-words text-muted-foreground">{message}</p>
        {correlationId !== undefined && (
          <p className="font-mono text-xs text-muted-foreground">
            {fmt(t.common.ref, { id: correlationId })}
          </p>
        )}
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
        <RotateCwIcon className={retrying ? 'animate-spin' : undefined} aria-hidden="true" />
        {t.common.retry}
      </Button>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-6 text-center md:p-10">
      <div className="text-muted-foreground" aria-hidden="true">
        {icon ?? <InboxIcon className="size-8" />}
      </div>
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        {description !== undefined && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight break-words md:text-2xl">{title}</h1>
        {description !== undefined && (
          <p className="text-sm break-words text-subtle-foreground">{description}</p>
        )}
      </div>
      {actions}
    </div>
  );
}
