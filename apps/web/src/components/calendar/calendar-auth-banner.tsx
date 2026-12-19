'use client';

import { CalendarX2Icon, Loader2Icon, XIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useCalendarConnectUrl, useCalendarStatus } from '@/hooks/use-calendar';
import { useCanManage } from '@/hooks/use-session';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';

/**
 * Global "Google Calendar access lost" banner (TOKEN_EXPIRED / REVOKED).
 * Reads the cached calendar status. Like `CalendarCard`, only OWNER / ADMIN get
 * the Reconnect CTA (`connect-url` is managers-only on the API); other roles
 * are told to ask a manager. Dismissal lasts for this page session only.
 */
export function CalendarAuthBanner() {
  const { t } = useI18n();
  const canManage = useCanManage();
  const status = useCalendarStatus();
  const connectUrl = useCalendarConnectUrl();
  const [redirecting, setRedirecting] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const s = status.data;
  if (s === undefined || dismissed) return null;
  if (s.status !== 'REVOKED' && s.status !== 'TOKEN_EXPIRED') return null;

  const busy = connectUrl.isPending || redirecting;
  const reconnect = () => {
    if (busy) return;
    connectUrl.mutate(undefined, {
      onSuccess: ({ url }) => {
        setRedirecting(true);
        window.location.assign(url);
      },
      onError: (err) => {
        toast.error(t.calendarBanner.reconnectError, { description: errorMessage(err) });
      },
    });
  };

  return (
    <div
      role="alert"
      className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-danger-soft px-4 py-2 text-sm text-danger-soft-foreground lg:px-6"
    >
      <CalendarX2Icon className="size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-60">
        <span className="font-medium">
          {s.status === 'REVOKED' ? t.calendarBanner.revoked : t.calendarBanner.expired}
        </span>{' '}
        {canManage ? t.calendarBanner.leadCapture : t.calendarBanner.askManager}
      </p>
      {canManage && (
        <Button size="sm" onClick={reconnect} disabled={busy} className="min-h-8">
          {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {t.calendarBanner.reconnect}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="size-8"
        onClick={() => {
          setDismissed(true);
        }}
        aria-label={t.calendarBanner.dismiss}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}
