'use client';

import {
  type BookingMode,
  type BookingResourceDto,
  CreateBookingRequestSchema,
  type ServiceDto,
  toLocalDate,
} from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField, fieldA11y } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useAvailability, useCreateBooking } from '@/hooks/use-bookings';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import {
  type Guests,
  TimePicker,
  type TimeSelection,
  buildAvailabilityQuery,
  initialTimeSelection,
  isSelectionBookable,
} from './time-picker';

const ANY_RESOURCE = '__any__';

type FieldKey = 'customerName' | 'customerPhone' | 'customerEmail' | 'notes' | 'serviceId';

export function NewBookingDialog({
  open,
  onOpenChange,
  mode,
  timezone,
  services,
  resources,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: BookingMode;
  timezone: string;
  services: readonly ServiceDto[];
  resources: readonly BookingResourceDto[];
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t.bookings.dialogNewTitle}</DialogTitle>
          <DialogDescription>{t.bookings.dialogNewDescription}</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open: every opening starts from a clean form and a fresh idempotency key. */}
        <NewBookingForm
          mode={mode}
          timezone={timezone}
          services={services}
          resources={resources}
          onDone={() => {
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function NewBookingForm({
  mode,
  timezone,
  services,
  resources,
  onDone,
}: {
  mode: BookingMode;
  timezone: string;
  services: readonly ServiceDto[];
  resources: readonly BookingResourceDto[];
  onDone: () => void;
}) {
  const { t } = useI18n();
  const create = useCreateBooking();
  const [today] = useState(() => toLocalDate(new Date(), timezone));
  const [idempotencyKey] = useState(() => `web:${crypto.randomUUID()}`);
  const [serviceId, setServiceId] = useState<string | null>(services[0]?.id ?? null);
  const [resourceId, setResourceId] = useState<string | null>(null);
  const [selection, setSelection] = useState<TimeSelection>(() => initialTimeSelection(today));
  const [guests, setGuests] = useState<Guests>({
    partySize: 2,
    adults: 2,
    children: 0,
    quantity: 1,
  });
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [formError, setFormError] = useState('');
  const pending = create.isPending;

  // Units input only when the chosen (or any) resource can host parallel bookings.
  const multiUnit =
    resourceId === null
      ? resources.some((r) => r.unitCapacity > 1)
      : resources.some((r) => r.id === resourceId && r.unitCapacity > 1);
  const quantity = multiUnit ? guests.quantity : 1;
  const query = buildAvailabilityQuery(mode, serviceId, resourceId, selection, {
    ...guests,
    quantity,
  });
  const availability = useAvailability(query);
  const bookable = isSelectionBookable(mode, selection, availability.data);

  if (services.length === 0) {
    return <p className="text-sm text-muted-foreground">{t.bookings.noServices}</p>;
  }

  const submit = () => {
    if (pending || serviceId === null || !bookable) return;
    const time =
      mode === 'MULTI_DAY'
        ? {
            checkInDate: selection.checkIn,
            checkOutDate: selection.checkOut,
            adultsCount: guests.adults,
            childrenCount: guests.children,
          }
        : {
            startAt: selection.startAt ?? '',
            ...(mode === 'TABLE' ? { partySize: guests.partySize } : {}),
          };
    const parsed = CreateBookingRequestSchema.safeParse({
      serviceId,
      ...time,
      ...(resourceId === null ? {} : { resourceId }),
      ...(quantity > 1 ? { quantity } : {}),
      customerName,
      ...(customerPhone.trim() === '' ? {} : { customerPhone }),
      ...(customerEmail.trim() === '' ? {} : { customerEmail }),
      ...(notes.trim() === '' ? {} : { notes }),
      idempotencyKey,
    });
    if (!parsed.success) {
      const next: Partial<Record<FieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (
          (key === 'customerName' ||
            key === 'customerPhone' ||
            key === 'customerEmail' ||
            key === 'notes' ||
            key === 'serviceId') &&
          next[key] === undefined
        ) {
          next[key] = issue.message;
        }
      }
      setFieldErrors(next);
      return;
    }
    setFieldErrors({});
    setFormError('');
    create.mutate(parsed.data, {
      onSuccess: () => {
        toast.success(t.bookings.created);
        onDone();
      },
      onError: (err) => {
        if (isApiError(err) && err.code === 'SLOT_UNAVAILABLE') {
          setSelection((s) => ({ ...s, startAt: null }));
          setFormError(t.bookings.slotTaken);
          return;
        }
        setFormError(errorMessage(err));
      },
    });
  };

  const guestInput = (id: string, label: string, value: number, min: number, key: keyof Guests) => (
    <FormField id={id} label={label}>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={1000}
        value={value}
        disabled={pending}
        onChange={(e) => {
          const n = Number.parseInt(e.target.value, 10);
          setGuests((g) => ({ ...g, [key]: Number.isNaN(n) ? min : Math.max(min, n) }));
          setSelection((s) => ({ ...s, startAt: null }));
        }}
      />
    </FormField>
  );

  return (
    <form
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField id="nb-service" label={t.bookings.fieldService} error={fieldErrors.serviceId}>
          <Select
            value={serviceId ?? undefined}
            disabled={pending}
            onValueChange={(v) => {
              setServiceId(v);
              setSelection((s) => ({ ...s, startAt: null }));
            }}
          >
            <SelectTrigger id="nb-service">
              <SelectValue placeholder={t.bookings.fieldServicePlaceholder} />
            </SelectTrigger>
            <SelectContent>
              {services.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        <FormField id="nb-resource" label={t.bookings.fieldResource}>
          <Select
            value={resourceId ?? ANY_RESOURCE}
            disabled={pending}
            onValueChange={(v) => {
              setResourceId(v === ANY_RESOURCE ? null : v);
              setSelection((s) => ({ ...s, startAt: null }));
            }}
          >
            <SelectTrigger id="nb-resource">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY_RESOURCE}>{t.bookings.fieldResourceAny}</SelectItem>
              {resources.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      </div>

      {(mode === 'TABLE' || multiUnit) && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {mode === 'TABLE' &&
            guestInput('nb-party', t.bookings.fieldPartySize, guests.partySize, 1, 'partySize')}
          {multiUnit &&
            guestInput('nb-quantity', t.bookings.fieldQuantity, guests.quantity, 1, 'quantity')}
        </div>
      )}
      {mode === 'MULTI_DAY' && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {guestInput('nb-adults', t.bookings.fieldAdults, guests.adults, 1, 'adults')}
          {guestInput('nb-children', t.bookings.fieldChildren, guests.children, 0, 'children')}
        </div>
      )}

      <TimePicker
        mode={mode}
        today={today}
        timezone={timezone}
        selection={selection}
        onChange={setSelection}
        availability={query === null ? null : availability}
        disabled={pending}
        idPrefix="nb"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField
          id="nb-name"
          label={t.bookings.fieldCustomerName}
          error={fieldErrors.customerName}
        >
          <Input
            {...fieldA11y('nb-name', fieldErrors.customerName)}
            autoComplete="off"
            value={customerName}
            disabled={pending}
            onChange={(e) => {
              setCustomerName(e.target.value);
            }}
          />
        </FormField>
        <FormField
          id="nb-phone"
          label={t.bookings.fieldCustomerPhone}
          error={fieldErrors.customerPhone}
        >
          <Input
            {...fieldA11y('nb-phone', fieldErrors.customerPhone)}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="+374 77 123456"
            value={customerPhone}
            disabled={pending}
            onChange={(e) => {
              setCustomerPhone(e.target.value);
            }}
          />
        </FormField>
        <FormField
          id="nb-email"
          label={t.bookings.fieldCustomerEmail}
          error={fieldErrors.customerEmail}
          description={t.bookings.fieldCustomerEmailHint}
          className="sm:col-span-2"
        >
          <Input
            {...fieldA11y('nb-email', fieldErrors.customerEmail)}
            type="email"
            inputMode="email"
            autoComplete="off"
            placeholder="name@example.com"
            value={customerEmail}
            disabled={pending}
            onChange={(e) => {
              setCustomerEmail(e.target.value);
            }}
          />
        </FormField>
      </div>
      <FormField id="nb-notes" label={t.bookings.fieldNotes} error={fieldErrors.notes}>
        <Textarea
          {...fieldA11y('nb-notes', fieldErrors.notes)}
          rows={2}
          value={notes}
          disabled={pending}
          onChange={(e) => {
            setNotes(e.target.value);
          }}
        />
      </FormField>

      {formError !== '' && (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onDone}>
          {t.common.cancel}
        </Button>
        <Button type="submit" disabled={pending || !bookable}>
          {pending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
          {pending ? t.bookings.creating : bookable ? t.bookings.create : t.bookings.pickSlot}
        </Button>
      </DialogFooter>
    </form>
  );
}
