'use client';

import type { CalendarRedirectResult } from '@stratosfera/shared';
import { CircleAlertIcon, CircleCheckIcon, XIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n/context';
import { cn } from '@/lib/utils';

/**
 * Inline result of the Google OAuth round-trip. The page (RSC) reads
 * `?calendar=` and passes it in; dismissing hides the banner and drops the
 * query param so a refresh does not show it again.
 */
export function CalendarResultBanner({ result }: { result: CalendarRedirectResult }) {
  const { t } = useI18n();
  const router = useRouter();
  const [visible, setVisible] = useState(true);
  if (!visible) return null;
  const ok = result === 'connected';
  return (
    <div
      role={ok ? 'status' : 'alert'}
      className={cn(
        'flex min-w-0 items-start gap-3 rounded-xl border p-3 text-sm',
        ok
          ? 'border-success/30 bg-success-soft text-success-soft-foreground'
          : 'border-destructive/30 bg-danger-soft text-danger-soft-foreground',
      )}
    >
      {ok ? (
        <CircleCheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CircleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1 break-words">
        {ok ? t.bookings.connectedBanner : t.bookings.errorBanner}
      </p>
      <Button
        variant="ghost"
        size="icon"
        className="-my-2 shrink-0"
        aria-label={t.bookings.dismiss}
        onClick={() => {
          setVisible(false);
          router.replace('/bookings', { scroll: false });
        }}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </div>
  );
}
