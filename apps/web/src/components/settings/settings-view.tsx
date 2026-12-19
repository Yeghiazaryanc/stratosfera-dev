'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  COMMON_TIMEZONES,
  LANGUAGE_CODES,
  LANGUAGE_LABELS,
  LanguageCodeSchema,
  SUPPORTED_CURRENCIES,
  SupportedCurrencySchema,
  TimezoneSchema,
  type Workspace,
} from '@stratosfera/shared';
import { Loader2Icon, MailIcon } from 'lucide-react';
import { useMemo } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ErrorState, PageHeader } from '@/components/async-states';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { FormField, fieldA11y } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useCanManage } from '@/hooks/use-session';
import { useUpdateWorkspace, useWorkspace } from '@/hooks/use-workspace';
import { errorMessage } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';

const SettingsFormSchema = z.object({
  name: z.string().trim().min(2, { error: 'Name is too short' }).max(80),
  timezone: TimezoneSchema,
  currency: SupportedCurrencySchema,
  defaultLanguage: LanguageCodeSchema,
  weeklyWinEnabled: z.boolean(),
});
type SettingsFormValues = z.infer<typeof SettingsFormSchema>;

function SettingsForm({ workspace, canManage }: { workspace: Workspace; canManage: boolean }) {
  const { t } = useI18n();
  const update = useUpdateWorkspace();
  const values = useMemo<SettingsFormValues>(
    () => ({
      name: workspace.name,
      timezone: workspace.timezone,
      currency: workspace.currency,
      defaultLanguage: workspace.defaultLanguage,
      weeklyWinEnabled: workspace.weeklyWinEnabled,
    }),
    [workspace],
  );
  const form = useForm<SettingsFormValues>({ resolver: zodResolver(SettingsFormSchema), values });
  const { errors, isDirty } = form.formState;
  const readOnly = !canManage || update.isPending;
  const timezones: readonly string[] = COMMON_TIMEZONES.some((tz) => tz === workspace.timezone)
    ? COMMON_TIMEZONES
    : [workspace.timezone, ...COMMON_TIMEZONES];

  const onSubmit = (v: SettingsFormValues) => {
    update.mutate(v, {
      onSuccess: () => toast.success(t.settings.saved),
      onError: (err) => toast.error(t.common.couldNotSave, { description: errorMessage(err) }),
    });
  };

  return (
    <Card className="w-full max-w-2xl min-w-0">
      <CardHeader>
        <CardTitle>{t.settings.cardTitle}</CardTitle>
        <CardDescription>
          {t.settings.address} <span className="font-mono break-all">{workspace.slug}</span>
        </CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
      >
        <CardContent className="grid gap-4">
          <FormField id="ws-name" label={t.settings.businessName} error={errors.name?.message}>
            <Input
              {...fieldA11y('ws-name', errors.name?.message)}
              disabled={readOnly}
              {...form.register('name')}
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField
              id="ws-timezone"
              label={t.settings.timezone}
              error={errors.timezone?.message}
            >
              <Controller
                control={form.control}
                name="timezone"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                    <SelectTrigger id="ws-timezone">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {timezones.map((tz) => (
                        <SelectItem key={tz} value={tz}>
                          {tz}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
            <FormField
              id="ws-currency"
              label={t.settings.currency}
              error={errors.currency?.message}
            >
              <Controller
                control={form.control}
                name="currency"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                    <SelectTrigger id="ws-currency">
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
            <FormField
              id="ws-language"
              label={t.settings.defaultLanguage}
              error={errors.defaultLanguage?.message}
            >
              <Controller
                control={form.control}
                name="defaultLanguage"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                    <SelectTrigger id="ws-language">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGE_CODES.map((l) => (
                        <SelectItem key={l} value={l}>
                          {LANGUAGE_LABELS[l]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
          </div>
          <div className="flex min-w-0 items-start justify-between gap-3 rounded-md border px-3 py-2">
            <div className="flex min-w-0 gap-2">
              <MailIcon
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <label htmlFor="ws-weekly-win" className="text-sm font-medium">
                  {t.settings.weeklyWinLabel}
                </label>
                <p id="ws-weekly-win-hint" className="text-xs text-muted-foreground">
                  {t.settings.weeklyWinHint}
                </p>
              </div>
            </div>
            <Controller
              control={form.control}
              name="weeklyWinEnabled"
              render={({ field }) => (
                <Switch
                  id="ws-weekly-win"
                  checked={field.value}
                  onCheckedChange={field.onChange}
                  disabled={readOnly}
                  aria-describedby="ws-weekly-win-hint"
                />
              )}
            />
          </div>
        </CardContent>
        <CardFooter className="mt-6 flex-col-reverse items-stretch gap-2 sm:flex-row sm:items-center sm:justify-end">
          {canManage ? (
            <>
              <Button
                variant="outline"
                className="w-full sm:w-auto"
                disabled={!isDirty || update.isPending}
                onClick={() => {
                  form.reset(values);
                }}
              >
                {t.common.discard}
              </Button>
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={!isDirty || update.isPending}
              >
                {update.isPending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                {update.isPending ? t.common.saving : t.common.saveChanges}
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t.settings.managersOnly}</p>
          )}
        </CardFooter>
      </form>
    </Card>
  );
}

export function SettingsView() {
  const { t } = useI18n();
  const workspace = useWorkspace();
  const canManage = useCanManage();
  return (
    <div className="space-y-6">
      <PageHeader title={t.settings.title} description={t.settings.description} />
      {workspace.isPending ? (
        <Skeleton className="h-72 max-w-2xl rounded-xl" aria-busy="true" />
      ) : workspace.isError ? (
        <ErrorState
          error={workspace.error}
          onRetry={() => void workspace.refetch()}
          retrying={workspace.isFetching}
          title={t.settings.loadError}
        />
      ) : (
        <SettingsForm workspace={workspace.data} canManage={canManage} />
      )}
    </div>
  );
}
