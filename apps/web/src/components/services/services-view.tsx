'use client';

import type { ServiceDto, SupportedCurrency } from '@stratosfera/shared';
import {
  FileSpreadsheetIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
  ScissorsIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useCanManage } from '@/hooks/use-session';
import { useWorkspace } from '@/hooks/use-workspace';
import { useDeactivateService, useServices, useUpdateService } from '@/hooks/use-services';
import { errorMessage } from '@/lib/api-client';
import { servicePriceLabel } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ServiceDialog } from './service-dialog';
import { ServicesImportDialog } from './services-import-dialog';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

/** Fixed price as an amount; FREE / UNSET as a badge (never "0 AMD"). */
function ServicePrice({ service }: { service: ServiceDto }) {
  const { t } = useI18n();
  const label = servicePriceLabel(service.priceMinor, service.priceStatus, service.currency, {
    free: t.services.priceFree,
    unset: t.services.priceUnset,
  });
  if (service.priceStatus === 'SET') return <>{label}</>;
  return <Badge variant={service.priceStatus === 'FREE' ? 'success' : 'warning'}>{label}</Badge>;
}

export function ServicesView() {
  const { t } = useI18n();
  const services = useServices();
  const workspace = useWorkspace();
  const canManage = useCanManage();
  const deactivate = useDeactivateService();
  const reactivate = useUpdateService();
  const [dialog, setDialog] = useState<{ open: boolean; service: ServiceDto | null }>({
    open: false,
    service: null,
  });
  const [importOpen, setImportOpen] = useState(false);
  // New services default to the workspace currency; creation waits until it is known.
  const defaultCurrency: SupportedCurrency | undefined = workspace.data?.currency;
  const busyId = deactivate.isPending
    ? deactivate.variables
    : reactivate.isPending
      ? reactivate.variables.id
      : null;

  const toggleActive = (service: ServiceDto) => {
    const onError = (err: unknown) => {
      toast.error(t.services.updateFailed, { description: errorMessage(err) });
    };
    if (service.isActive) {
      deactivate.mutate(service.id, {
        onSuccess: () => toast.success(fmt(t.services.deactivated, { name: service.name })),
        onError,
      });
    } else {
      reactivate.mutate(
        { id: service.id, patch: { isActive: true } },
        {
          onSuccess: () => toast.success(fmt(t.services.activated, { name: service.name })),
          onError,
        },
      );
    }
  };

  // Editing keeps the service's own currency; creating uses the workspace currency.
  const dialogCurrency = dialog.service?.currency ?? defaultCurrency;

  const openCreate = () => {
    setDialog({ open: true, service: null });
  };

  const renderActions = (s: ServiceDto) => (
    <div className="flex justify-end gap-1">
      <Button
        variant="ghost"
        size="sm"
        aria-label={fmt(t.services.edit, { name: s.name })}
        onClick={() => {
          setDialog({ open: true, service: s });
        }}
      >
        <PencilIcon aria-hidden="true" />
        <span className="md:sr-only">{t.services.editShort}</span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={fmt(s.isActive ? t.services.deactivate : t.services.activate, { name: s.name })}
        disabled={busyId !== null}
        onClick={() => {
          toggleActive(s);
        }}
      >
        {busyId === s.id ? (
          <Loader2Icon className="animate-spin" aria-hidden="true" />
        ) : (
          <PowerIcon aria-hidden="true" />
        )}
        <span className="md:sr-only">
          {s.isActive ? t.services.deactivateShort : t.services.activateShort}
        </span>
      </Button>
    </div>
  );

  const loadMore = services.hasNextPage && (
    <div className="p-3 text-center">
      <Button
        variant="outline"
        size="sm"
        disabled={services.isFetchingNextPage}
        onClick={() => void services.fetchNextPage()}
      >
        {services.isFetchingNextPage && <Loader2Icon className="animate-spin" aria-hidden="true" />}
        {t.common.loadMore}
      </Button>
    </div>
  );

  const items = services.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.services.title}
        description={t.services.description}
        actions={
          canManage ? (
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
              <Button
                variant="outline"
                onClick={() => {
                  setImportOpen(true);
                }}
              >
                <FileSpreadsheetIcon aria-hidden="true" /> {t.services.import}
              </Button>
              <Button onClick={openCreate} disabled={defaultCurrency === undefined}>
                <PlusIcon aria-hidden="true" /> {t.services.add}
              </Button>
            </div>
          ) : undefined
        }
      />

      {services.isPending ? (
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : services.isError ? (
        <ErrorState
          error={services.error}
          onRetry={() => void services.refetch()}
          retrying={services.isFetching}
          title={t.services.loadError}
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ScissorsIcon className="size-8" />}
          title={t.services.emptyTitle}
          description={t.services.emptyDescription}
          action={
            canManage ? (
              <Button onClick={openCreate} disabled={defaultCurrency === undefined}>
                {t.services.addFirst}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="grid gap-3 md:hidden" aria-label="Services catalog">
            {items.map((s) => (
              <li
                key={s.id}
                className={cn(
                  'min-w-0 rounded-xl border bg-card p-4 shadow-sm',
                  !s.isActive && 'text-muted-foreground',
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{s.name}</p>
                    {s.category !== null && (
                      <Badge variant="outline" className="mt-1">
                        {s.category}
                      </Badge>
                    )}
                    {s.description !== null && (
                      <p className="mt-0.5 line-clamp-2 text-xs break-words text-muted-foreground">
                        {s.description}
                      </p>
                    )}
                  </div>
                  <Badge variant={s.isActive ? 'success' : 'outline'}>
                    {s.isActive ? t.common.active : t.common.inactive}
                  </Badge>
                </div>
                <div className="mt-3 flex items-center justify-between text-sm tabular-nums">
                  <span className="text-muted-foreground">
                    {fmt(t.common.minutesShort, { n: s.durationMinutes })}
                  </span>
                  <span className="font-semibold">
                    <ServicePrice service={s} />
                  </span>
                </div>
                {canManage && <div className="mt-2 border-t pt-2">{renderActions(s)}</div>}
              </li>
            ))}
            {loadMore !== false && <li>{loadMore}</li>}
          </ul>
          <Card className="hidden gap-0 overflow-hidden py-0 md:flex">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">{t.services.title}</caption>
                <thead className="border-b bg-muted/60 text-left text-xs text-muted-foreground uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.services.colService}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.services.colDuration}
                    </th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">
                      {t.services.colPrice}
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      {t.services.colStatus}
                    </th>
                    {canManage && (
                      <th scope="col" className="px-4 py-3 text-right font-medium">
                        <span className="sr-only">{t.knowledge.colActions}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((s) => (
                    <tr key={s.id} className={s.isActive ? undefined : 'text-muted-foreground'}>
                      <td className="px-4 py-3">
                        <p className="font-medium">{s.name}</p>
                        {s.category !== null && (
                          <Badge variant="outline" className="mt-1">
                            {s.category}
                          </Badge>
                        )}
                        {s.description !== null && (
                          <p className="line-clamp-1 text-xs text-muted-foreground">
                            {s.description}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                        {fmt(t.common.minutesShort, { n: s.durationMinutes })}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">
                        <ServicePrice service={s} />
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={s.isActive ? 'success' : 'outline'}>
                          {s.isActive ? t.common.active : t.common.inactive}
                        </Badge>
                      </td>
                      {canManage && <td className="px-4 py-3">{renderActions(s)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {loadMore !== false && <div className="border-t">{loadMore}</div>}
          </Card>
        </>
      )}

      {!canManage && items.length > 0 && (
        <p className="text-sm text-muted-foreground">{t.services.managersOnly}</p>
      )}

      {canManage && dialogCurrency !== undefined && (
        <ServiceDialog
          open={dialog.open}
          service={dialog.service}
          defaultCurrency={dialogCurrency}
          onOpenChange={(open) => {
            setDialog((d) => ({ ...d, open }));
          }}
        />
      )}
      {canManage && <ServicesImportDialog open={importOpen} onOpenChange={setImportOpen} />}
    </div>
  );
}
