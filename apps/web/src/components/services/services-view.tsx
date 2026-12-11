'use client';

import { type ServiceDto, type SupportedCurrency, formatMinorCurrency } from '@stratosfera/shared';
import { Loader2Icon, PencilIcon, PlusIcon, PowerIcon, ScissorsIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState, PageHeader } from '@/components/async-states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useCanManage, useMe } from '@/hooks/use-session';
import { useDeactivateService, useServices, useUpdateService } from '@/hooks/use-services';
import { errorMessage } from '@/lib/api-client';
import { ServiceDialog } from './service-dialog';

export function ServicesView() {
  const services = useServices();
  const me = useMe();
  const canManage = useCanManage();
  const deactivate = useDeactivateService();
  const reactivate = useUpdateService();
  const [dialog, setDialog] = useState<{ open: boolean; service: ServiceDto | null }>({
    open: false,
    service: null,
  });
  const defaultCurrency: SupportedCurrency = me.data?.tenant.currency ?? 'AMD';
  const busyId = deactivate.isPending
    ? deactivate.variables
    : reactivate.isPending
      ? reactivate.variables.id
      : null;

  const toggleActive = (service: ServiceDto) => {
    const onError = (err: unknown) => {
      toast.error('Could not update service', { description: errorMessage(err) });
    };
    if (service.isActive) {
      deactivate.mutate(service.id, {
        onSuccess: () => toast.success(`“${service.name}” deactivated`),
        onError,
      });
    } else {
      reactivate.mutate(
        { id: service.id, patch: { isActive: true } },
        { onSuccess: () => toast.success(`“${service.name}” activated`), onError },
      );
    }
  };

  const openCreate = () => {
    setDialog({ open: true, service: null });
  };

  const items = services.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Services & Prices"
        description="Your catalog is the single source of truth for every price and duration the AI quotes."
        actions={
          canManage ? (
            <Button onClick={openCreate}>
              <PlusIcon aria-hidden="true" /> Add service
            </Button>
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
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ScissorsIcon className="size-8" />}
          title="No services yet"
          description="Add your services with prices and durations so the AI can answer pricing questions."
          action={
            canManage ? <Button onClick={openCreate}>Add your first service</Button> : undefined
          }
        />
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Services catalog</caption>
              <thead className="border-b bg-muted/40 text-left text-xs text-muted-foreground uppercase">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Service
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Duration
                  </th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">
                    Price
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Status
                  </th>
                  {canManage && (
                    <th scope="col" className="px-4 py-3 text-right font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y">
                {items.map((s) => (
                  <tr key={s.id} className={s.isActive ? undefined : 'text-muted-foreground'}>
                    <td className="px-4 py-3">
                      <p className="font-medium">{s.name}</p>
                      {s.description !== null && (
                        <p className="line-clamp-1 text-xs text-muted-foreground">
                          {s.description}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                      {s.durationMinutes} min
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap tabular-nums">
                      {formatMinorCurrency(s.priceMinor, s.currency)}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={s.isActive ? 'success' : 'outline'}>
                        {s.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </td>
                    {canManage && (
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Edit ${s.name}`}
                            onClick={() => {
                              setDialog({ open: true, service: s });
                            }}
                          >
                            <PencilIcon aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={s.isActive ? `Deactivate ${s.name}` : `Activate ${s.name}`}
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
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {services.hasNextPage && (
            <div className="border-t p-3 text-center">
              <Button
                variant="outline"
                size="sm"
                disabled={services.isFetchingNextPage}
                onClick={() => void services.fetchNextPage()}
              >
                {services.isFetchingNextPage && (
                  <Loader2Icon className="animate-spin" aria-hidden="true" />
                )}
                Load more
              </Button>
            </div>
          )}
        </Card>
      )}

      {!canManage && items.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Only owners and admins can edit the catalog.
        </p>
      )}

      {canManage && (
        <ServiceDialog
          open={dialog.open}
          service={dialog.service}
          defaultCurrency={defaultCurrency}
          onOpenChange={(open) => {
            setDialog((d) => ({ ...d, open }));
          }}
        />
      )}
    </div>
  );
}
