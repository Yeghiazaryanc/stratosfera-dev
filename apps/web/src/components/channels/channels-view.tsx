'use client';

import type { ChannelStatusItem, ChannelsResponse } from '@stratosfera/shared';
import {
  CameraIcon,
  FlaskConicalIcon,
  Loader2Icon,
  type LucideIcon,
  MessageCircleIcon,
  UnplugIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, PageHeader } from '@/components/async-states';
import { CalendarCard } from '@/components/bookings/calendar-card';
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
import { Skeleton } from '@/components/ui/skeleton';
import { useChannels, useDisconnectChannel } from '@/hooks/use-channels';
import { useCanManage } from '@/hooks/use-session';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { ConnectDialog } from './connect-dialog';
import { SimulatorPanel } from './simulator-panel';

type MetaChannel = 'WHATSAPP' | 'INSTAGRAM';

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-wrap justify-between gap-x-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate font-medium">{value}</dd>
    </div>
  );
}

function MetaChannelCard({
  channel,
  item,
  config,
  canManage,
  icon: Icon,
}: {
  channel: MetaChannel;
  item: ChannelStatusItem | undefined;
  config: ChannelsResponse;
  canManage: boolean;
  icon: LucideIcon;
}) {
  const { t, intl } = useI18n();
  const disconnect = useDisconnectChannel();
  const [connectOpen, setConnectOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isWa = channel === 'WHATSAPP';
  const title = isWa ? t.channels.whatsappTitle : t.channels.instagramTitle;
  const live = item?.connected === true ? item : null;
  const connected = live !== null;
  const needsAttention =
    item !== undefined &&
    (item.status === 'ERROR' || item.status === 'REVOKED' || item.status === 'TOKEN_EXPIRED');

  const confirmDisconnect = () => {
    if (disconnect.isPending) return;
    disconnect.mutate(channel, {
      onSuccess: () => {
        setConfirmOpen(false);
        toast.success(fmt(t.channels.disconnectedToast, { channel: title }));
      },
      onError: (err) => {
        toast.error(t.common.couldNotSave, { description: errorMessage(err) });
      },
    });
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <CardTitle className="flex min-w-0 items-center gap-2">
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{title}</span>
          </CardTitle>
          <div className="flex flex-wrap gap-1.5">
            {item?.mode === 'mock' && connected && <Badge variant="info">{t.channels.demo}</Badge>}
            {connected ? (
              <Badge variant="success">{t.channels.connected}</Badge>
            ) : needsAttention ? (
              <Badge variant="danger">{t.channels.needsAttention}</Badge>
            ) : (
              <Badge variant="muted">{t.channels.notConnected}</Badge>
            )}
          </div>
        </div>
        <CardDescription>
          {isWa ? t.channels.whatsappDescription : t.channels.instagramDescription}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {live !== null && (
          <dl className="grid gap-1.5 rounded-md border px-3 py-2">
            {live.displayName !== null && (
              <Detail
                label={isWa ? t.channels.number : t.channels.account}
                value={live.displayName}
              />
            )}
            {isWa && live.wabaId !== null && (
              <Detail label={t.channels.wabaId} value={live.wabaId} />
            )}
            {isWa && (
              <Detail
                label={t.channels.coexistence}
                value={live.coexistenceEnabled ? t.channels.coexistenceOn : '—'}
              />
            )}
            {live.lastSyncAt !== null && (
              <p className="pt-1 text-xs text-muted-foreground">
                {fmt(t.channels.connectedSince, {
                  date: new Intl.DateTimeFormat(intl, { dateStyle: 'medium' }).format(
                    new Date(live.lastSyncAt),
                  ),
                })}
              </p>
            )}
          </dl>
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
                <UnplugIcon aria-hidden="true" /> {t.channels.disconnect}
              </Button>
            ) : (
              <Button
                className="w-full sm:w-auto"
                onClick={() => {
                  setConnectOpen(true);
                }}
              >
                {needsAttention ? t.channels.reconnect : t.channels.connect}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t.channels.managersOnly}</p>
        )}
      </CardContent>

      <ConnectDialog
        channel={channel}
        open={connectOpen}
        onOpenChange={setConnectOpen}
        config={config}
      />

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!disconnect.isPending) setConfirmOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {fmt(t.channels.disconnectTitle, { channel: title })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t.channels.disconnectDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnect.isPending}>{t.common.cancel}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={disconnect.isPending}
              onClick={confirmDisconnect}
            >
              {disconnect.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {disconnect.isPending ? t.channels.disconnecting : t.channels.disconnect}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function ChannelsSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className="h-48 w-full rounded-xl" />
      ))}
    </div>
  );
}

export function ChannelsView() {
  const { t } = useI18n();
  const canManage = useCanManage();
  const channels = useChannels();

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader title={t.channels.title} description={t.channels.description} />
      {channels.isPending ? (
        <ChannelsSkeleton />
      ) : channels.isError ? (
        <ErrorState
          error={channels.error}
          title={t.channels.loadError}
          retrying={channels.isFetching}
          onRetry={() => {
            void channels.refetch();
          }}
        />
      ) : (
        <>
          {channels.data.metaMode === 'mock' && (
            <p
              role="note"
              className="flex items-start gap-2 rounded-md bg-info-soft px-3 py-2 text-sm text-info-soft-foreground"
            >
              <FlaskConicalIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {t.channels.demoBanner}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <MetaChannelCard
              channel="WHATSAPP"
              icon={MessageCircleIcon}
              item={channels.data.items.find((i) => i.type === 'WHATSAPP')}
              config={channels.data}
              canManage={canManage}
            />
            <MetaChannelCard
              channel="INSTAGRAM"
              icon={CameraIcon}
              item={channels.data.items.find((i) => i.type === 'INSTAGRAM')}
              config={channels.data}
              canManage={canManage}
            />
            <CalendarCard canManage={canManage} />
          </div>
          {channels.data.metaMode === 'mock' && canManage && (
            <SimulatorPanel
              whatsappConnected={channels.data.items.some(
                (i) => i.type === 'WHATSAPP' && i.connected,
              )}
              instagramConnected={channels.data.items.some(
                (i) => i.type === 'INSTAGRAM' && i.connected,
              )}
            />
          )}
        </>
      )}
    </div>
  );
}
