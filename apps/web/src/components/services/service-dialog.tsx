'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  CURRENCY_DECIMALS,
  CATEGORY_MAX_LENGTH,
  PRICE_STATUSES,
  PriceStatusSchema,
  type ServiceDto,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
  SupportedCurrencySchema,
  minorToMajorString,
  parseMajorToMinor,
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
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useCreateService, useUpdateService } from '@/hooks/use-services';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

/** Sentinel issue message; the localized, currency-aware text is rendered in the component. */
const PRICE_FORMAT_ERROR = 'price_format';
const PRICE_REQUIRED_ERROR = 'Enter a price';

const ServiceFormSchema = z
  .object({
    name: z.string().trim().min(1, { error: 'Enter a service name' }).max(120),
    description: z.string().trim().max(1000),
    category: z
      .string()
      .trim()
      .max(CATEGORY_MAX_LENGTH)
      .refine((v) => !/[[\]]/.test(v), { error: 'Square brackets are not allowed' }),
    durationMinutes: z
      .number({ error: 'Enter a duration in minutes' })
      .int({ error: 'Whole minutes only' })
      .min(5, { error: 'Minimum 5 minutes' })
      .max(1440, { error: 'Maximum 24 hours' }),
    priceStatus: PriceStatusSchema,
    price: z.string().trim(),
    currency: SupportedCurrencySchema,
    isActive: z.boolean(),
  })
  .superRefine((v, ctx) => {
    // Only a fixed price needs an amount; FREE / UNSET are stored as 0 with their status.
    if (v.priceStatus !== 'SET') return;
    if (v.price === '') {
      ctx.addIssue({ code: 'custom', path: ['price'], message: PRICE_REQUIRED_ERROR });
      return;
    }
    if (parseMajorToMinor(v.price, v.currency) === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['price'],
        message: PRICE_FORMAT_ERROR,
      });
    }
  });
type ServiceFormValues = z.infer<typeof ServiceFormSchema>;

function defaults(service: ServiceDto | null, currency: SupportedCurrency): ServiceFormValues {
  if (service === null) {
    return {
      name: '',
      description: '',
      category: '',
      durationMinutes: 60,
      priceStatus: 'SET',
      price: '',
      currency,
      isActive: true,
    };
  }
  return {
    name: service.name,
    description: service.description ?? '',
    category: service.category ?? '',
    durationMinutes: service.durationMinutes,
    priceStatus: service.priceStatus,
    price:
      service.priceStatus === 'SET' ? minorToMajorString(service.priceMinor, service.currency) : '',
    currency: service.currency,
    isActive: service.isActive,
  };
}

export function ServiceDialog({
  open,
  onOpenChange,
  service,
  defaultCurrency,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null → create mode. */
  service: ServiceDto | null;
  defaultCurrency: SupportedCurrency;
}) {
  const { t } = useI18n();
  const create = useCreateService();
  const update = useUpdateService();
  const pending = create.isPending || update.isPending;
  const [formError, setFormError] = useState('');
  const values = useMemo(() => defaults(service, defaultCurrency), [service, defaultCurrency]);
  const form = useForm<ServiceFormValues>({
    resolver: zodResolver(ServiceFormSchema),
    values,
  });
  const { errors } = form.formState;
  const decimals = CURRENCY_DECIMALS[form.watch('currency')];
  const wholeUnits = decimals === 0;
  const priceStatus = form.watch('priceStatus');
  const priceError =
    errors.price?.message === PRICE_FORMAT_ERROR
      ? wholeUnits
        ? t.services.priceWholeOnly
        : fmt(t.services.priceDecimals, { decimals })
      : errors.price?.message;

  const onSubmit = (values: ServiceFormValues) => {
    const priceMinor =
      values.priceStatus === 'SET' ? parseMajorToMinor(values.price, values.currency) : 0;
    if (priceMinor === null) return;
    setFormError('');
    const payload = {
      name: values.name,
      description: values.description === '' ? null : values.description,
      category: values.category === '' ? null : values.category,
      durationMinutes: values.durationMinutes,
      priceStatus: values.priceStatus,
      priceMinor,
      currency: values.currency,
      isActive: values.isActive,
    };
    const callbacks = {
      onSuccess: () => {
        toast.success(service === null ? t.services.added : t.services.updated);
        onOpenChange(false);
      },
      onError: (err: unknown) => {
        if (isApiError(err) && err.fieldErrors !== undefined) {
          for (const [field, messages] of Object.entries(err.fieldErrors)) {
            const message = messages[0];
            if (message === undefined) continue;
            if (field === 'priceMinor') form.setError('price', { message });
            else if (
              field === 'name' ||
              field === 'description' ||
              field === 'category' ||
              field === 'durationMinutes' ||
              field === 'currency' ||
              field === 'priceStatus'
            ) {
              form.setError(field, { message });
            }
          }
        }
        setFormError(errorMessage(err));
      },
    };
    if (service === null) create.mutate(payload, callbacks);
    else update.mutate({ id: service.id, patch: payload }, callbacks);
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
            {service === null ? t.services.dialogAdd : t.services.dialogEdit}
          </DialogTitle>
          <DialogDescription>{t.services.dialogDescription}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            void form.handleSubmit(onSubmit)(e);
          }}
        >
          <FormField
            id="svc-name"
            label={t.services.fieldName}
            error={errors.name?.message}
            description={t.services.fieldNameHint}
          >
            <Input
              {...fieldA11y('svc-name', errors.name?.message)}
              disabled={pending}
              {...form.register('name')}
            />
          </FormField>
          <FormField
            id="svc-description"
            label={t.services.fieldDescription}
            error={errors.description?.message}
          >
            <Textarea
              {...fieldA11y('svc-description', errors.description?.message)}
              rows={2}
              disabled={pending}
              {...form.register('description')}
            />
          </FormField>
          <FormField
            id="svc-category"
            label={t.services.fieldCategory}
            error={errors.category?.message}
            description={t.services.fieldCategoryHint}
          >
            <Input
              {...fieldA11y('svc-category', errors.category?.message)}
              placeholder="Massage"
              autoComplete="off"
              maxLength={CATEGORY_MAX_LENGTH}
              disabled={pending}
              {...form.register('category')}
            />
          </FormField>
          <FormField
            id="svc-price-status"
            label={t.services.fieldPriceStatus}
            error={errors.priceStatus?.message}
            description={priceStatus === 'UNSET' ? t.services.priceStatusUnsetHint : undefined}
          >
            <Controller
              control={form.control}
              name="priceStatus"
              render={({ field }) => (
                <Select
                  value={field.value}
                  onValueChange={(next) => {
                    const parsed = PriceStatusSchema.safeParse(next);
                    if (!parsed.success) return;
                    field.onChange(parsed.data);
                    if (parsed.data !== 'SET') form.clearErrors('price');
                  }}
                  disabled={pending}
                >
                  <SelectTrigger id="svc-price-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRICE_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s === 'SET'
                          ? t.services.priceStatusSet
                          : s === 'FREE'
                            ? t.services.priceStatusFree
                            : t.services.priceStatusUnset}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField
              id="svc-duration"
              label={t.services.fieldDuration}
              error={errors.durationMinutes?.message}
            >
              <Input
                {...fieldA11y('svc-duration', errors.durationMinutes?.message)}
                type="number"
                inputMode="numeric"
                min={5}
                step={5}
                disabled={pending}
                {...form.register('durationMinutes', { valueAsNumber: true })}
              />
            </FormField>
            <FormField id="svc-price" label={t.services.fieldPrice} error={priceError}>
              <Input
                {...fieldA11y('svc-price', priceError)}
                inputMode={wholeUnits ? 'numeric' : 'decimal'}
                placeholder={
                  priceStatus === 'SET'
                    ? wholeUnits
                      ? '12000'
                      : '19.99'
                    : priceStatus === 'FREE'
                      ? t.services.priceFree
                      : t.services.priceUnset
                }
                disabled={pending || priceStatus !== 'SET'}
                {...form.register('price')}
              />
            </FormField>
            <FormField
              id="svc-currency"
              label={t.services.fieldCurrency}
              error={errors.currency?.message}
            >
              <Controller
                control={form.control}
                name="currency"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={pending}>
                    <SelectTrigger id="svc-currency">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
          </div>
          <div className="flex items-center justify-between rounded-md border px-3 py-2">
            <Label htmlFor="svc-active">{t.services.fieldActive}</Label>
            <Controller
              control={form.control}
              name="isActive"
              render={({ field }) => (
                <Switch
                  id="svc-active"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={pending}
                />
              )}
            />
          </div>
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
              {pending ? t.common.saving : service === null ? t.services.dialogAdd : t.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
