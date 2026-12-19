'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  BOOKING_RESOURCE_MAX_CAPACITY,
  CATEGORY_MAX_LENGTH,
  type BookingResourceDto,
  RESOURCE_KINDS,
  ResourceKindSchema,
} from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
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
import { useCreateBookingResource, useUpdateBookingResource } from '@/hooks/use-booking-resources';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';

const ResourceFormSchema = z.object({
  name: z.string().trim().min(1, { error: 'Enter a name' }).max(80),
  kind: ResourceKindSchema,
  capacity: z
    .number({ error: 'Enter a capacity' })
    .int({ error: 'Whole numbers only' })
    .min(1, { error: 'Minimum 1' })
    .max(BOOKING_RESOURCE_MAX_CAPACITY),
  unitCapacity: z
    .number({ error: 'Enter the number of units' })
    .int({ error: 'Whole numbers only' })
    .min(1, { error: 'Minimum 1' })
    .max(BOOKING_RESOURCE_MAX_CAPACITY),
  category: z
    .string()
    .trim()
    .max(CATEGORY_MAX_LENGTH)
    .refine((v) => !/[[\]]/.test(v), { error: 'Square brackets are not allowed' }),
  googleCalendarId: z.string().trim().max(255),
});
type ResourceFormValues = z.infer<typeof ResourceFormSchema>;

function defaults(resource: BookingResourceDto | null): ResourceFormValues {
  if (resource === null) {
    return {
      name: '',
      kind: 'SPECIALIST',
      capacity: 1,
      unitCapacity: 1,
      category: '',
      googleCalendarId: '',
    };
  }
  return {
    name: resource.name,
    kind: resource.kind,
    capacity: resource.capacity,
    unitCapacity: resource.unitCapacity,
    category: resource.category ?? '',
    googleCalendarId: resource.googleCalendarId ?? '',
  };
}

export function ResourceDialog({
  open,
  onOpenChange,
  resource,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null → create mode. */
  resource: BookingResourceDto | null;
}) {
  const { t } = useI18n();
  const create = useCreateBookingResource();
  const update = useUpdateBookingResource();
  const pending = create.isPending || update.isPending;
  const [formError, setFormError] = useState('');
  const values = useMemo(() => defaults(resource), [resource]);
  const form = useForm<ResourceFormValues>({ resolver: zodResolver(ResourceFormSchema), values });
  const { errors } = form.formState;

  const onSubmit = (v: ResourceFormValues) => {
    setFormError('');
    const payload = {
      name: v.name,
      kind: v.kind,
      capacity: v.capacity,
      unitCapacity: v.unitCapacity,
      category: v.category === '' ? null : v.category,
      googleCalendarId: v.googleCalendarId === '' ? null : v.googleCalendarId,
    };
    const callbacks = {
      onSuccess: () => {
        toast.success(resource === null ? t.bookings.resourceAdded : t.bookings.resourceUpdated);
        onOpenChange(false);
      },
      onError: (err: unknown) => {
        if (isApiError(err) && err.fieldErrors !== undefined) {
          for (const [field, messages] of Object.entries(err.fieldErrors)) {
            const message = messages[0];
            if (message === undefined) continue;
            if (
              field === 'name' ||
              field === 'kind' ||
              field === 'capacity' ||
              field === 'unitCapacity' ||
              field === 'category' ||
              field === 'googleCalendarId'
            ) {
              form.setError(field, { message });
            }
          }
        }
        setFormError(errorMessage(err));
      },
    };
    if (resource === null) create.mutate({ ...payload, isActive: true }, callbacks);
    else update.mutate({ id: resource.id, patch: payload }, callbacks);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) setFormError('');
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {resource === null ? t.bookings.resourceDialogAdd : t.bookings.resourceDialogEdit}
          </DialogTitle>
          <DialogDescription>{t.bookings.resourceDialogDescription}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            void form.handleSubmit(onSubmit)(e);
          }}
        >
          <FormField
            id="res-name"
            label={t.bookings.fieldResourceName}
            error={errors.name?.message}
          >
            <Input
              {...fieldA11y('res-name', errors.name?.message)}
              disabled={pending}
              {...form.register('name')}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField id="res-kind" label={t.bookings.fieldKind} error={errors.kind?.message}>
              <Controller
                control={form.control}
                name="kind"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                    <SelectTrigger id="res-kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RESOURCE_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {t.bookings.kinds[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
            <FormField
              id="res-capacity"
              label={t.bookings.fieldCapacity}
              error={errors.capacity?.message}
            >
              <Input
                {...fieldA11y('res-capacity', errors.capacity?.message)}
                type="number"
                inputMode="numeric"
                min={1}
                max={BOOKING_RESOURCE_MAX_CAPACITY}
                disabled={pending}
                {...form.register('capacity', { valueAsNumber: true })}
              />
            </FormField>
          </div>
          <FormField
            id="res-units"
            label={t.bookings.fieldUnitCapacity}
            error={errors.unitCapacity?.message}
            description={t.bookings.fieldUnitCapacityHint}
          >
            <Input
              {...fieldA11y('res-units', errors.unitCapacity?.message)}
              type="number"
              inputMode="numeric"
              min={1}
              max={BOOKING_RESOURCE_MAX_CAPACITY}
              disabled={pending}
              {...form.register('unitCapacity', { valueAsNumber: true })}
            />
          </FormField>
          <FormField
            id="res-category"
            label={t.bookings.fieldResourceCategory}
            error={errors.category?.message}
            description={t.bookings.fieldResourceCategoryHint}
          >
            <Input
              {...fieldA11y('res-category', errors.category?.message)}
              placeholder="Massage"
              autoComplete="off"
              maxLength={CATEGORY_MAX_LENGTH}
              disabled={pending}
              {...form.register('category')}
            />
          </FormField>
          <FormField
            id="res-calendar"
            label={t.bookings.fieldCalendar}
            error={errors.googleCalendarId?.message}
            description={t.bookings.fieldCalendarHint}
          >
            <Input
              {...fieldA11y('res-calendar', errors.googleCalendarId?.message)}
              placeholder="primary"
              autoComplete="off"
              disabled={pending}
              {...form.register('googleCalendarId')}
            />
          </FormField>
          {formError !== '' && (
            <p
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {formError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                onOpenChange(false);
              }}
            >
              {t.common.cancel}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
              {pending
                ? t.common.saving
                : resource === null
                  ? t.bookings.addResource
                  : t.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
