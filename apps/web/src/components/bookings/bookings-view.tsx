'use client';

import type { BookingDto, CalendarRedirectResult } from '@stratosfera/shared';
import { PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAiConfig } from '@/hooks/use-ai-config';
import { useBookingResources } from '@/hooks/use-booking-resources';
import { useServices } from '@/hooks/use-services';
import { useCanManage, useMe } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';
import { AppointmentsList } from './appointments-list';
import { CalendarResultBanner } from './calendar-result-banner';
import { CancelBookingDialog } from './cancel-dialog';
import { NewBookingDialog } from './new-booking-dialog';
import { RescheduleDialog } from './reschedule-dialog';
import { ResourcesPanel } from './resources-panel';
import { WaitlistPanel } from './waitlist-panel';

export function BookingsView({
  calendarResult,
  initialTab = null,
}: {
  calendarResult: CalendarRedirectResult | null;
  initialTab?: 'waitlist' | null;
}) {
  const { t } = useI18n();
  const me = useMe();
  const canManage = useCanManage();
  const aiConfig = useAiConfig();
  const services = useServices();
  const resources = useBookingResources();
  const [newOpen, setNewOpen] = useState(false);
  const [rescheduling, setRescheduling] = useState<BookingDto | null>(null);
  const [cancelling, setCancelling] = useState<BookingDto | null>(null);

  const timezone = me.data?.tenant.timezone ?? 'Asia/Yerevan';
  const mode = aiConfig.data?.config.bookingMode ?? 'HOURLY';
  const activeServices = (services.data?.pages.flatMap((p) => p.items) ?? []).filter(
    (s) => s.isActive,
  );
  const activeResources = (resources.data?.items ?? []).filter((r) => r.isActive);
  const ready = me.isSuccess && aiConfig.isSuccess && services.isSuccess && resources.isSuccess;

  return (
    <div className="space-y-6">
      {calendarResult !== null && <CalendarResultBanner result={calendarResult} />}
      <PageHeader
        title={t.bookings.title}
        description={t.bookings.description}
        actions={
          <Button
            className="w-full sm:w-auto"
            disabled={!ready}
            onClick={() => {
              setNewOpen(true);
            }}
          >
            <PlusIcon aria-hidden="true" /> {t.bookings.newBooking}
          </Button>
        }
      />
      <Tabs defaultValue={calendarResult !== null ? 'resources' : (initialTab ?? 'appointments')}>
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="appointments">{t.bookings.tabAppointments}</TabsTrigger>
          <TabsTrigger value="waitlist">{t.waitlist.tab}</TabsTrigger>
          <TabsTrigger value="resources">{t.bookings.tabResources}</TabsTrigger>
        </TabsList>
        <TabsContent value="appointments" className="mt-2">
          <AppointmentsList
            timezone={timezone}
            onReschedule={setRescheduling}
            onCancel={setCancelling}
          />
        </TabsContent>
        <TabsContent value="waitlist" className="mt-2">
          <WaitlistPanel />
        </TabsContent>
        <TabsContent value="resources" className="mt-2">
          <ResourcesPanel canManage={canManage} />
        </TabsContent>
      </Tabs>

      {ready && (
        <NewBookingDialog
          open={newOpen}
          onOpenChange={setNewOpen}
          mode={mode}
          timezone={timezone}
          services={activeServices}
          resources={activeResources}
        />
      )}
      <RescheduleDialog
        booking={rescheduling}
        timezone={timezone}
        onOpenChange={(open) => {
          if (!open) setRescheduling(null);
        }}
      />
      <CancelBookingDialog
        booking={cancelling}
        timezone={timezone}
        onOpenChange={(open) => {
          if (!open) setCancelling(null);
        }}
      />
    </div>
  );
}
