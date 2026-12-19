'use client';

import type { ConnectionStatus } from '@stratosfera/shared';
import { CalendarDaysIcon, InfoIcon, Loader2Icon, UnplugIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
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
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ErrorState } from '@/components/async-states';
import {
  useCalendarConnectUrl,
  useCalendarList,
  useCalendarStatus,
  useDisconnectCalendar,
  useSelectCalendar,
} from '@/hooks/use-calendar';
import { errorMessage } from '@/lib/api-client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { formatDateTime } from '@/lib/i18n/date-format';

function statusLabel(status: ConnectionStatus, t: Dictionary): string {
  switch (status) {
    case 'CONNECTED':
      return t.bookings.calendarStatusConnected;
    case 'REVOKED':
      return t.bookings.calendarStatusRevoked;
    case 'TOKEN_EXPIRED':
      return t.bookings.calendarStatusExpired;
    case 'DISCONNECTED':
    case 'ERROR':
      return t.bookings.calendarStatusNotConnected;
  }
}

export function CalendarCard({ canManage }: { canManage: boolean }) {
  const { t, locale } = useI18n();
  const status = useCalendarStatus();
  const connected = status.data?.connected === true;
  const calendars = useCalendarList(connected && canManage);
  const connectUrl = useCalendarConnectUrl();
  const select = useSelectCalendar();
  const disconnect = useDisconnectCalendar();
  const [redirecting, setRedirecting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const connect = () => {
    if (connectUrl.isPending || redirecting) return;
    connectUrl.mutate(undefined, {
      onSuccess: ({ url }) => {
        setRedirecting(true);
        window.location.assign(url);
      },
      onError: (err) => {
        toast.error(t.bookings.errorBanner, { description: errorMessage(err) });
      },
    });
  };

  const confirmDisconnect = async () => {
    if (disconnect.isPending) return;
    try {
      await disconnect.mutateAsync();
      toast.success(t.bookings.disconnected);
      setConfirmOpen(false);
    } catch (err: unknown) {
      toast.error(t.common.couldNotSave, { description: errorMessage(err) });
    }
  };

  if (status.isPending) return <Skeleton className="h-36 w-full" aria-busy="true" />;
  if (status.isError) {
    return (
      <ErrorState
        error={status.error}
        onRetry={() => void status.refetch()}
        retrying={status.isFetching}
        title={t.bookings.calendarLoadError}
      />
    );
  }

  const s = status.data;
  const connecting = connectUrl.isPending || redirecting;
  const needsReconnect = s.status === 'REVOKED' || s.status === 'TOKEN_EXPIRED';

  return (
    <Card className="gap-4">
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarDaysIcon className="size-4 text-primary" aria-hidden="true" />
            {t.bookings.calendarTitle}
          </CardTitle>
          <Badge variant={s.mode === 'mock' ? 'muted' : 'info'}>
            {s.mode === 'mock' ? t.bookings.calendarModeMock : t.bookings.calendarModeLive}
          </Badge>
          <Badge variant={connected ? 'success' : needsReconnect ? 'warning' : 'outline'}>
            {statusLabel(s.status, t)}
          </Badge>
        </div>
        <CardDescription>
          {connected
            ? t.bookings.calendarConnectedDescription
            : t.bookings.calendarDisconnectedDescription}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {!connected && (
          <div
            role="note"
            aria-label={t.bookings.calendarLeadCaptureTitle}
            className="flex min-w-0 gap-3 rounded-lg border border-primary/20 bg-accent p-3 text-sm text-accent-foreground"
          >
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium break-words">{t.bookings.calendarLeadCaptureTitle}</p>
              <ul className="list-disc space-y-1 ps-4 break-words">
                <li>{t.bookings.calendarLeadCaptureSandbox}</li>
                <li>{t.bookings.calendarLeadCaptureLive}</li>
              </ul>
            </div>
          </div>
        )}
        {connected && canManage && (
          <div className="grid min-w-0 gap-2 sm:max-w-sm">
            <Label htmlFor="calendar-select">{t.bookings.calendarSelectLabel}</Label>
            {calendars.isPending ? (
              <Skeleton className="h-9 w-full" />
            ) : calendars.isError ? (
              <div
                className="flex flex-wrap items-center gap-2 text-sm text-destructive"
                role="alert"
              >
                {t.bookings.calendarsLoadError}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={calendars.isFetching}
                  onClick={() => void calendars.refetch()}
                >
                  {t.common.retry}
                </Button>
              </div>
            ) : (
              <Select
                value={calendars.data.selectedCalendarId ?? undefined}
                disabled={select.isPending}
                onValueChange={(calendarId) => {
                  select.mutate(calendarId, {
                    onSuccess: () => toast.success(t.bookings.calendarSelected),
                    onError: (err) => {
                      toast.error(t.common.couldNotSave, { description: errorMessage(err) });
                    },
                  });
                }}
              >
                <SelectTrigger id="calendar-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {calendars.data.items.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.summary}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}
        {connected && s.lastSyncAt !== null && (
          <p className="text-xs text-muted-foreground">
            {fmt(t.bookings.calendarLastSync, {
              time: formatDateTime(locale, s.lastSyncAt),
            })}
          </p>
        )}
        {canManage ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            {connected ? (
              <Button
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => {
                  setConfirmOpen(true);
                }}
              >
                <UnplugIcon aria-hidden="true" /> {t.bookings.calendarDisconnect}
              </Button>
            ) : (
              <Button className="w-full sm:w-auto" disabled={connecting} onClick={connect}>
                {connecting && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                {connecting
                  ? t.bookings.calendarConnecting
                  : needsReconnect
                    ? t.bookings.calendarReconnect
                    : t.bookings.calendarConnect}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t.bookings.managersOnlyCalendar}</p>
        )}
        {connected && (
          <details className="rounded-lg border p-3 text-sm">
            <summary className="cursor-pointer font-medium">
              {t.bookings.calendarConventionsTitle}
            </summary>
            <ul className="mt-2 grid list-disc gap-1 ps-5 text-muted-foreground">
              <li>{t.bookings.calendarConventionsCategory}</li>
              <li>{t.bookings.calendarConventionsClosed}</li>
              <li>{t.bookings.calendarConventionsOther}</li>
            </ul>
          </details>
        )}
      </CardContent>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setConfirmOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t.bookings.disconnectTitle}</AlertDialogTitle>
            <AlertDialogDescription>{t.bookings.disconnectDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnect.isPending}>{t.common.cancel}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={disconnect.isPending}
              onClick={() => void confirmDisconnect()}
            >
              {disconnect.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {t.bookings.calendarDisconnect}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
