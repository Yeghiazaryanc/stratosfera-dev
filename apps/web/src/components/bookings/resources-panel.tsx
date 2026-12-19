'use client';

import type { BookingResourceDto } from '@stratosfera/shared';
import { Loader2Icon, PencilIcon, PlusIcon, PowerIcon, UsersIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useBookingResources,
  useDeactivateBookingResource,
  useUpdateBookingResource,
} from '@/hooks/use-booking-resources';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';
import { CalendarCard } from './calendar-card';
import { ResourceDialog } from './resource-dialog';

export function ResourcesPanel({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  const resources = useBookingResources();
  const deactivate = useDeactivateBookingResource();
  const reactivate = useUpdateBookingResource();
  const [dialog, setDialog] = useState<{ open: boolean; resource: BookingResourceDto | null }>({
    open: false,
    resource: null,
  });
  const busyId = deactivate.isPending
    ? deactivate.variables
    : reactivate.isPending
      ? reactivate.variables.id
      : null;

  const toggle = (r: BookingResourceDto) => {
    const onError = (err: unknown) => {
      toast.error(t.common.couldNotSave, { description: errorMessage(err) });
    };
    if (r.isActive) {
      deactivate.mutate(r.id, {
        onSuccess: () => toast.success(fmt(t.bookings.resourceDeactivated, { name: r.name })),
        onError,
      });
    } else {
      reactivate.mutate(
        { id: r.id, patch: { isActive: true } },
        {
          onSuccess: () => toast.success(fmt(t.bookings.resourceActivated, { name: r.name })),
          onError,
        },
      );
    }
  };

  const items = resources.data?.items ?? [];

  return (
    <div className="grid min-w-0 gap-6">
      <CalendarCard canManage={canManage} />
      <Card className="gap-4">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1.5">
              <CardTitle className="text-base">{t.bookings.resourcesTitle}</CardTitle>
              <CardDescription>{t.bookings.resourcesDescription}</CardDescription>
            </div>
            {canManage && (
              <Button
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => {
                  setDialog({ open: true, resource: null });
                }}
              >
                <PlusIcon aria-hidden="true" /> {t.bookings.addResource}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {resources.isPending ? (
            <div className="space-y-2" aria-busy="true">
              {Array.from({ length: 3 }, (_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : resources.isError ? (
            <ErrorState
              error={resources.error}
              onRetry={() => void resources.refetch()}
              retrying={resources.isFetching}
              title={t.bookings.resourcesLoadError}
            />
          ) : items.length === 0 ? (
            <EmptyState icon={<UsersIcon className="size-8" />} title={t.bookings.resourcesEmpty} />
          ) : (
            <ul className="divide-y rounded-lg border">
              {items.map((r) => (
                <li
                  key={r.id}
                  className={cn(
                    'flex min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between',
                    !r.isActive && 'text-muted-foreground',
                  )}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium break-words">{r.name}</p>
                      <Badge variant="outline">{t.bookings.kinds[r.kind]}</Badge>
                      {r.category !== null && <Badge variant="outline">{r.category}</Badge>}
                      {r.unitCapacity > 1 && (
                        <Badge variant="muted">
                          {fmt(t.bookings.unitsBadge, { count: r.unitCapacity })}
                        </Badge>
                      )}
                      {!r.isActive && <Badge variant="muted">{t.common.inactive}</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs break-all text-muted-foreground">
                      {fmt(t.bookings.capacityValue, { n: r.capacity })} ·{' '}
                      {r.googleCalendarId ?? t.bookings.calendarDefault}
                    </p>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={fmt(t.bookings.editResource, { name: r.name })}
                        onClick={() => {
                          setDialog({ open: true, resource: r });
                        }}
                      >
                        <PencilIcon aria-hidden="true" />
                        <span className="sm:sr-only">{t.services.editShort}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={fmt(
                          r.isActive ? t.bookings.deactivateResource : t.bookings.activateResource,
                          { name: r.name },
                        )}
                        disabled={busyId !== null}
                        onClick={() => {
                          toggle(r);
                        }}
                      >
                        {busyId === r.id ? (
                          <Loader2Icon className="animate-spin" aria-hidden="true" />
                        ) : (
                          <PowerIcon aria-hidden="true" />
                        )}
                        <span className="sm:sr-only">
                          {r.isActive ? t.services.deactivateShort : t.services.activateShort}
                        </span>
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!canManage && items.length > 0 && (
            <p className="mt-3 text-sm text-muted-foreground">{t.bookings.managersOnlyResources}</p>
          )}
        </CardContent>
      </Card>
      {canManage && (
        <ResourceDialog
          open={dialog.open}
          resource={dialog.resource}
          onOpenChange={(open) => {
            setDialog((d) => ({ ...d, open }));
          }}
        />
      )}
    </div>
  );
}
