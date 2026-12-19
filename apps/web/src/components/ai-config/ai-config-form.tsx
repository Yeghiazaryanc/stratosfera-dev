'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  AI_LANGUAGE_LABELS,
  type AiConfig,
  AiLanguageSchema,
  BOOKING_BUFFER_MAX_MINUTES,
  BOOKING_WEBHOOK_SECRET_MIN_LENGTH,
  BOOKING_MODES,
  BookingModeSchema,
  DayHoursSchema,
  FOLLOW_UP_DELAY_MAX_MINUTES,
  FOLLOW_UP_DELAY_MIN_MINUTES,
  HttpUrlSchema,
  LLM_MODELS,
  HUMAN_REPLY_PAUSE_MAX_MINUTES,
  HUMAN_REPLY_PAUSE_MIN_MINUTES,
  HUMAN_REPLY_PAUSE_PRESETS,
  MESSAGE_DEBOUNCE_MAX_SECONDS,
  MESSAGE_DEBOUNCE_MIN_SECONDS,
  LlmModelSchema,
  SUPPORTED_AI_LANGUAGES,
  TONES_OF_VOICE,
  TTS_VOICE_IDS,
  TimeOfDaySchema,
  ToneOfVoiceSchema,
  TtsVoiceSchema,
  WEEKDAYS,
  type Weekday,
} from '@stratosfera/shared';
import {
  AudioLinesIcon,
  ClockFadingIcon,
  EyeIcon,
  Loader2Icon,
  type LucideIcon,
  MessageCircleHeartIcon,
  MessagesSquareIcon,
  PauseCircleIcon,
  SendIcon,
  StarIcon,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { useSendTestWebhook, useUpdateAiConfig } from '@/hooks/use-ai-config';
import { errorMessage } from '@/lib/api-client';
import { formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

const optionalHttpUrl = z
  .string()
  .trim()
  .refine((v) => v === '' || HttpUrlSchema.safeParse(v).success, {
    error: 'Enter a valid http(s) link',
  });

const AiConfigFormSchema = z.object({
  is24x7: z.boolean(),
  depositPaymentUrl: optionalHttpUrl,
  bookingWebhookUrl: optionalHttpUrl,
  /** Write-only: empty keeps the stored secret; it is never read back. */
  bookingWebhookSecret: z
    .string()
    .trim()
    .refine((v) => v === '' || v.length >= BOOKING_WEBHOOK_SECRET_MIN_LENGTH, {
      error: `At least ${String(BOOKING_WEBHOOK_SECRET_MIN_LENGTH)} characters`,
    })
    .refine((v) => v.length <= 256, { error: 'At most 256 characters' }),
  voiceReplyEnabled: z.boolean(),
  voiceId: TtsVoiceSchema,
  smartFollowUpEnabled: z.boolean(),
  followUpDelayMinutes: z
    .number({ error: 'Enter minutes' })
    .int({ error: 'Whole minutes only' })
    .min(FOLLOW_UP_DELAY_MIN_MINUTES, {
      error: `Minimum ${String(FOLLOW_UP_DELAY_MIN_MINUTES)} minutes`,
    })
    .max(FOLLOW_UP_DELAY_MAX_MINUTES, {
      error: `Maximum ${String(FOLLOW_UP_DELAY_MAX_MINUTES)} minutes`,
    }),
  reviewBoosterEnabled: z.boolean(),
  reviewUrl: optionalHttpUrl,
  humanReplyPauseMinutes: z
    .number()
    .int()
    .min(HUMAN_REPLY_PAUSE_MIN_MINUTES)
    .max(HUMAN_REPLY_PAUSE_MAX_MINUTES),
  messageDebounceSeconds: z
    .number({ error: 'Enter seconds' })
    .int({ error: 'Whole seconds only' })
    .min(MESSAGE_DEBOUNCE_MIN_SECONDS)
    .max(MESSAGE_DEBOUNCE_MAX_SECONDS, {
      error: `Maximum ${String(MESSAGE_DEBOUNCE_MAX_SECONDS)} seconds`,
    }),
  bookingMode: BookingModeSchema,
  bookingBufferMinutes: z
    .number({ error: 'Enter minutes' })
    .int({ error: 'Whole minutes only' })
    .min(0)
    .max(BOOKING_BUFFER_MAX_MINUTES, {
      error: `Maximum ${String(BOOKING_BUFFER_MAX_MINUTES)} minutes`,
    }),
  checkInTime: TimeOfDaySchema,
  checkOutTime: TimeOfDaySchema,
  businessAddress: z.string().trim().max(300),
  googleMapsUrl: optionalHttpUrl,
  personaName: z.string().trim().min(1, { error: 'Give your assistant a name' }).max(60),
  toneOfVoice: ToneOfVoiceSchema,
  supportedLanguages: z.array(AiLanguageSchema).min(1, { error: 'Select at least one language' }),
  systemPromptOverride: z.string().max(4000),
  fallbackMessage: z.string().max(1000),
  visionEnabled: z.boolean(),
  llmModel: LlmModelSchema,
  monthlyTokenBudget: z.number({ error: 'Enter a number' }).int().min(0).max(1_000_000_000),
  businessHours: z.object({
    mon: DayHoursSchema,
    tue: DayHoursSchema,
    wed: DayHoursSchema,
    thu: DayHoursSchema,
    fri: DayHoursSchema,
    sat: DayHoursSchema,
    sun: DayHoursSchema,
  }),
});
type AiConfigFormValues = z.infer<typeof AiConfigFormSchema>;

/** 30 / 45 / 60 presets, plus a custom API-set value (30–60) so it stays visible. */
function pauseOptions(current: number): number[] {
  const presets: number[] = [...HUMAN_REPLY_PAUSE_PRESETS];
  return presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b);
}

function toFormValues(config: AiConfig): AiConfigFormValues {
  const llmModel = LlmModelSchema.safeParse(config.llmModel);
  const voiceId = TtsVoiceSchema.safeParse(config.voiceId);
  return {
    is24x7: config.is24x7,
    depositPaymentUrl: config.depositPaymentUrl ?? '',
    bookingWebhookUrl: config.bookingWebhookUrl ?? '',
    bookingWebhookSecret: '',
    personaName: config.personaName,
    toneOfVoice: config.toneOfVoice,
    supportedLanguages: config.supportedLanguages,
    systemPromptOverride: config.systemPromptOverride ?? '',
    fallbackMessage: config.fallbackMessage ?? '',
    visionEnabled: config.visionEnabled,
    llmModel: llmModel.success ? llmModel.data : 'gpt-4o-mini',
    monthlyTokenBudget: config.monthlyTokenBudget,
    businessHours: config.businessHours,
    bookingMode: config.bookingMode,
    bookingBufferMinutes: config.bookingBufferMinutes,
    checkInTime: config.checkInTime,
    checkOutTime: config.checkOutTime,
    businessAddress: config.businessAddress ?? '',
    googleMapsUrl: config.googleMapsUrl ?? '',
    voiceReplyEnabled: config.voiceReplyEnabled,
    voiceId: voiceId.success ? voiceId.data : 'alloy',
    smartFollowUpEnabled: config.smartFollowUpEnabled,
    followUpDelayMinutes: config.followUpDelayMinutes,
    reviewBoosterEnabled: config.reviewBoosterEnabled,
    reviewUrl: config.reviewUrl ?? '',
    messageDebounceSeconds: config.messageDebounceSeconds,
    humanReplyPauseMinutes: config.humanReplyPauseMinutes,
  };
}

/** Label + hint + switch row; `children` are the dependent settings. */
function ToggleRow({
  id,
  icon: Icon,
  label,
  hint,
  control,
  children,
}: {
  id: string;
  icon: LucideIcon;
  label: string;
  hint: string;
  control: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-3 rounded-md border px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-0.5">
          <Label htmlFor={id} className="gap-1.5">
            <Icon className="size-4" aria-hidden="true" /> {label}
          </Label>
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        </div>
        <div className="shrink-0">{control}</div>
      </div>
      {children}
    </div>
  );
}

export function AiConfigForm({
  config,
  monthTokensUsed,
  canManage,
}: {
  config: AiConfig;
  monthTokensUsed: number;
  canManage: boolean;
}) {
  const { t } = useI18n();
  const DAY_NAMES: Readonly<Record<Weekday, string>> = t.aiConfig.days;
  const update = useUpdateAiConfig();
  const testWebhook = useSendTestWebhook();
  /** Explicit "remove secret" intent, sent as `bookingWebhookSecret: null`. */
  const [clearSecret, setClearSecret] = useState(false);
  const values = useMemo(() => toFormValues(config), [config]);
  const form = useForm<AiConfigFormValues>({
    resolver: zodResolver(AiConfigFormSchema),
    values,
  });
  const { errors, isDirty } = form.formState;
  const readOnly = !canManage || update.isPending;
  const bookingMode = form.watch('bookingMode');
  const voiceReplyEnabled = form.watch('voiceReplyEnabled');
  const smartFollowUpEnabled = form.watch('smartFollowUpEnabled');
  const reviewBoosterEnabled = form.watch('reviewBoosterEnabled');
  const is24x7 = form.watch('is24x7');
  const switchField = (
    name:
      | 'is24x7'
      | 'visionEnabled'
      | 'voiceReplyEnabled'
      | 'smartFollowUpEnabled'
      | 'reviewBoosterEnabled',
  ) => (
    <Controller
      control={form.control}
      name={name}
      render={({ field }) => (
        <Switch
          id={name}
          checked={field.value}
          onCheckedChange={field.onChange}
          disabled={readOnly}
          aria-describedby={`${name}-hint`}
        />
      )}
    />
  );

  const onSubmit = ({ bookingWebhookSecret, ...values }: AiConfigFormValues) => {
    const secretPatch =
      bookingWebhookSecret !== ''
        ? { bookingWebhookSecret }
        : clearSecret
          ? { bookingWebhookSecret: null }
          : {};
    update.mutate(
      {
        ...values,
        ...secretPatch,
        depositPaymentUrl: values.depositPaymentUrl === '' ? null : values.depositPaymentUrl,
        bookingWebhookUrl: values.bookingWebhookUrl === '' ? null : values.bookingWebhookUrl,
        systemPromptOverride:
          values.systemPromptOverride.trim() === '' ? null : values.systemPromptOverride,
        fallbackMessage: values.fallbackMessage.trim() === '' ? null : values.fallbackMessage,
        businessAddress: values.businessAddress === '' ? null : values.businessAddress,
        googleMapsUrl: values.googleMapsUrl === '' ? null : values.googleMapsUrl,
        reviewUrl: values.reviewUrl === '' ? null : values.reviewUrl,
      },
      {
        onSuccess: () => {
          setClearSecret(false);
          toast.success(t.aiConfig.saved, { description: t.aiConfig.savedBody });
        },
        onError: (err) => {
          toast.error(t.common.couldNotSave, { description: errorMessage(err) });
        },
      },
    );
  };

  return (
    <form
      noValidate
      className="grid w-full max-w-full min-w-0 grid-cols-1 gap-6 xl:grid-cols-2"
      onSubmit={(e) => {
        void form.handleSubmit(onSubmit)(e);
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle>{t.aiConfig.personaTitle}</CardTitle>
          <CardDescription>{t.aiConfig.personaDescription}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <FormField
            id="personaName"
            label={t.aiConfig.assistantName}
            error={errors.personaName?.message}
          >
            <Input
              {...fieldA11y('personaName', errors.personaName?.message)}
              disabled={readOnly}
              {...form.register('personaName')}
            />
          </FormField>
          <FormField id="toneOfVoice" label={t.aiConfig.tone} error={errors.toneOfVoice?.message}>
            <Controller
              control={form.control}
              name="toneOfVoice"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                  <SelectTrigger id="toneOfVoice" aria-label={t.aiConfig.tone}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TONES_OF_VOICE.map((tone) => (
                      <SelectItem key={tone} value={tone}>
                        {t.aiConfig.tones[tone]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <fieldset className="grid gap-2">
            <legend className="mb-2 text-sm font-medium">{t.aiConfig.languages}</legend>
            <Controller
              control={form.control}
              name="supportedLanguages"
              render={({ field }) => (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                  {SUPPORTED_AI_LANGUAGES.map((code) => {
                    const checked = field.value.includes(code);
                    return (
                      <div
                        key={code}
                        className="flex min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2"
                      >
                        <Label htmlFor={`lang-${code}`} className="min-w-0">
                          {AI_LANGUAGE_LABELS[code]}
                        </Label>
                        <Switch
                          id={`lang-${code}`}
                          checked={checked}
                          disabled={readOnly}
                          onCheckedChange={(next) => {
                            field.onChange(
                              next
                                ? SUPPORTED_AI_LANGUAGES.filter(
                                    (c) => c === code || field.value.includes(c),
                                  )
                                : field.value.filter((c) => c !== code),
                            );
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            />
            <p className="text-xs text-muted-foreground">{t.aiConfig.languagesHint}</p>
            {errors.supportedLanguages?.message !== undefined && (
              <p role="alert" className="text-xs font-medium text-destructive">
                {errors.supportedLanguages.message}
              </p>
            )}
          </fieldset>
          <FormField
            id="systemPromptOverride"
            label={t.aiConfig.instructions}
            error={errors.systemPromptOverride?.message}
            description={t.aiConfig.instructionsHint}
          >
            <Textarea
              {...fieldA11y('systemPromptOverride', errors.systemPromptOverride?.message)}
              rows={4}
              disabled={readOnly}
              {...form.register('systemPromptOverride')}
            />
          </FormField>
          <FormField
            id="fallbackMessage"
            label={t.aiConfig.fallback}
            error={errors.fallbackMessage?.message}
            description={t.aiConfig.fallbackHint}
          >
            <Textarea
              {...fieldA11y('fallbackMessage', errors.fallbackMessage?.message)}
              rows={2}
              disabled={readOnly}
              {...form.register('fallbackMessage')}
            />
          </FormField>
        </CardContent>
      </Card>

      <div className="grid min-w-0 grid-cols-1 content-start gap-6">
        <Card>
          <CardHeader>
            <CardTitle>{t.aiConfig.hoursTitle}</CardTitle>
            <CardDescription>{t.aiConfig.hoursDescription}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-2">
            <ToggleRow
              id="is24x7"
              icon={ClockFadingIcon}
              label={t.aiConfig.is24x7Label}
              hint={t.aiConfig.is24x7Hint}
              control={switchField('is24x7')}
            />
            {is24x7 && (
              <p role="status" className="text-xs text-muted-foreground">
                {t.aiConfig.is24x7Bypass}
              </p>
            )}
            <div
              className={cn('grid gap-2', is24x7 && 'pointer-events-none opacity-50')}
              aria-disabled={is24x7}
              inert={is24x7}
            >
              {WEEKDAYS.map((day) => {
                const enabled = form.watch(`businessHours.${day}.enabled`);
                const dayErrors = errors.businessHours?.[day];
                const message =
                  dayErrors?.close?.message ?? dayErrors?.open?.message ?? dayErrors?.message;
                return (
                  <div key={day} className="grid min-w-0 gap-1">
                    <div className="flex min-w-0 flex-col gap-2 rounded-md border px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-center gap-3">
                        <Controller
                          control={form.control}
                          name={`businessHours.${day}.enabled`}
                          render={({ field }) => (
                            <Switch
                              id={`hours-${day}`}
                              checked={field.value}
                              onCheckedChange={field.onChange}
                              disabled={readOnly}
                              aria-label={fmt(t.aiConfig.dayOpen, { day: DAY_NAMES[day] })}
                            />
                          )}
                        />
                        <Label htmlFor={`hours-${day}`} className="min-w-0 truncate sm:w-24">
                          {DAY_NAMES[day]}
                        </Label>
                      </div>
                      {enabled ? (
                        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:flex sm:w-auto">
                          <Input
                            type="time"
                            className="w-full min-w-0 sm:w-28"
                            aria-label={fmt(t.aiConfig.opensAt, { day: DAY_NAMES[day] })}
                            disabled={readOnly}
                            {...form.register(`businessHours.${day}.open`)}
                          />
                          <span aria-hidden="true">–</span>
                          <Input
                            type="time"
                            className="w-full min-w-0 sm:w-28"
                            aria-label={fmt(t.aiConfig.closesAt, { day: DAY_NAMES[day] })}
                            aria-invalid={message !== undefined}
                            disabled={readOnly}
                            {...form.register(`businessHours.${day}.close`)}
                          />
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground sm:ml-auto">
                          {t.aiConfig.closed}
                        </span>
                      )}
                    </div>
                    {message !== undefined && (
                      <p role="alert" className="text-xs font-medium text-destructive">
                        {DAY_NAMES[day]}: {message}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.aiConfig.bookingTitle}</CardTitle>
            <CardDescription>{t.aiConfig.bookingDescription}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField id="bookingMode" label={t.aiConfig.bookingMode}>
                <Controller
                  control={form.control}
                  name="bookingMode"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                      <SelectTrigger id="bookingMode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BOOKING_MODES.map((m) => (
                          <SelectItem key={m} value={m}>
                            {t.aiConfig.bookingModes[m]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              {bookingMode === 'MULTI_DAY' ? (
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    id="checkInTime"
                    label={t.aiConfig.checkInTime}
                    error={errors.checkInTime?.message}
                  >
                    <Input
                      {...fieldA11y('checkInTime', errors.checkInTime?.message)}
                      type="time"
                      disabled={readOnly}
                      {...form.register('checkInTime')}
                    />
                  </FormField>
                  <FormField
                    id="checkOutTime"
                    label={t.aiConfig.checkOutTime}
                    error={errors.checkOutTime?.message}
                  >
                    <Input
                      {...fieldA11y('checkOutTime', errors.checkOutTime?.message)}
                      type="time"
                      disabled={readOnly}
                      {...form.register('checkOutTime')}
                    />
                  </FormField>
                </div>
              ) : (
                <FormField
                  id="bookingBufferMinutes"
                  label={t.aiConfig.bufferMinutes}
                  error={errors.bookingBufferMinutes?.message}
                  description={t.aiConfig.bufferHint}
                >
                  <Input
                    {...fieldA11y('bookingBufferMinutes', errors.bookingBufferMinutes?.message)}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={BOOKING_BUFFER_MAX_MINUTES}
                    step={5}
                    disabled={readOnly}
                    {...form.register('bookingBufferMinutes', { valueAsNumber: true })}
                  />
                </FormField>
              )}
            </div>
            <FormField
              id="businessAddress"
              label={t.aiConfig.businessAddress}
              error={errors.businessAddress?.message}
              description={t.aiConfig.businessAddressHint}
            >
              <Input
                {...fieldA11y('businessAddress', errors.businessAddress?.message)}
                disabled={readOnly}
                {...form.register('businessAddress')}
              />
            </FormField>
            <FormField
              id="googleMapsUrl"
              label={t.aiConfig.googleMapsUrl}
              error={errors.googleMapsUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl}
              description={t.aiConfig.googleMapsUrlHint}
            >
              <Input
                {...fieldA11y(
                  'googleMapsUrl',
                  errors.googleMapsUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl,
                )}
                type="url"
                inputMode="url"
                placeholder="https://maps.google.com/?q=…"
                disabled={readOnly}
                {...form.register('googleMapsUrl')}
              />
            </FormField>
            <FormField
              id="depositPaymentUrl"
              label={t.aiConfig.depositUrl}
              error={errors.depositPaymentUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl}
              description={t.aiConfig.depositUrlHint}
            >
              <Input
                {...fieldA11y(
                  'depositPaymentUrl',
                  errors.depositPaymentUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl,
                )}
                type="url"
                inputMode="url"
                placeholder="https://pay.example.com/deposit"
                disabled={readOnly}
                {...form.register('depositPaymentUrl')}
              />
            </FormField>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.aiConfig.webhookTitle}</CardTitle>
            <CardDescription>{t.aiConfig.webhookDescription}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <FormField
              id="bookingWebhookUrl"
              label={t.aiConfig.webhookUrl}
              error={errors.bookingWebhookUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl}
              description={t.aiConfig.webhookUrlHint}
            >
              <Input
                {...fieldA11y(
                  'bookingWebhookUrl',
                  errors.bookingWebhookUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl,
                )}
                type="url"
                inputMode="url"
                placeholder="https://hooks.example.com/bookings"
                disabled={readOnly}
                {...form.register('bookingWebhookUrl')}
              />
            </FormField>
            <FormField
              id="bookingWebhookSecret"
              label={
                <span className="flex flex-wrap items-center gap-2">
                  {t.aiConfig.webhookSecret}
                  {config.hasBookingWebhookSecret && !clearSecret && (
                    <Badge variant="success">{t.aiConfig.webhookSecretConfigured}</Badge>
                  )}
                </span>
              }
              error={errors.bookingWebhookSecret?.message}
              description={
                clearSecret ? t.aiConfig.webhookSecretWillClear : t.aiConfig.webhookSecretHint
              }
            >
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                <Input
                  {...fieldA11y('bookingWebhookSecret', errors.bookingWebhookSecret?.message)}
                  type="password"
                  autoComplete="new-password"
                  placeholder={config.hasBookingWebhookSecret ? '••••••••••••••••' : 'whsec_…'}
                  disabled={readOnly}
                  {...form.register('bookingWebhookSecret', {
                    onChange: () => {
                      setClearSecret(false);
                    },
                  })}
                />
                {config.hasBookingWebhookSecret && canManage && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full shrink-0 sm:w-auto"
                    disabled={readOnly || clearSecret}
                    onClick={() => {
                      setClearSecret(true);
                      form.setValue('bookingWebhookSecret', '', { shouldDirty: true });
                    }}
                  >
                    {t.aiConfig.webhookSecretClear}
                  </Button>
                )}
              </div>
            </FormField>
            {canManage && (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">{t.aiConfig.webhookTestHint}</p>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full shrink-0 sm:w-auto"
                  disabled={
                    testWebhook.isPending || update.isPending || config.bookingWebhookUrl === null
                  }
                  onClick={() => {
                    if (testWebhook.isPending) return;
                    testWebhook.mutate(undefined, {
                      onSuccess: (result) => {
                        if (result.ok) {
                          toast.success(t.aiConfig.webhookTestOk, {
                            description: fmt(t.aiConfig.webhookTestStatus, {
                              status: result.statusCode ?? '—',
                            }),
                          });
                        } else {
                          toast.error(t.aiConfig.webhookTestFailed, {
                            description:
                              result.statusCode === null
                                ? (result.errorCode ?? '')
                                : fmt(t.aiConfig.webhookTestStatus, { status: result.statusCode }),
                          });
                        }
                      },
                      onError: (err) => {
                        toast.error(t.aiConfig.webhookTestFailed, {
                          description: errorMessage(err),
                        });
                      },
                    });
                  }}
                >
                  {testWebhook.isPending ? (
                    <Loader2Icon className="animate-spin" aria-hidden="true" />
                  ) : (
                    <SendIcon aria-hidden="true" />
                  )}
                  {testWebhook.isPending ? t.aiConfig.webhookTestSending : t.aiConfig.webhookTest}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.aiConfig.modelTitle}</CardTitle>
            <CardDescription>
              {formatInteger(monthTokensUsed)} tokens used this month.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField id="llmModel" label={t.aiConfig.model}>
                <Controller
                  control={form.control}
                  name="llmModel"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange} disabled={readOnly}>
                      <SelectTrigger id="llmModel">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LLM_MODELS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              <FormField
                id="monthlyTokenBudget"
                label={t.aiConfig.budget}
                error={errors.monthlyTokenBudget?.message}
              >
                <Input
                  {...fieldA11y('monthlyTokenBudget', errors.monthlyTokenBudget?.message)}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1000}
                  disabled={readOnly}
                  {...form.register('monthlyTokenBudget', { valueAsNumber: true })}
                />
              </FormField>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.aiConfig.automationTitle}</CardTitle>
            <CardDescription>{t.aiConfig.automationDescription}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3">
            <div className="grid min-w-0 gap-3 rounded-md border px-3 py-2">
              <FormField
                id="messageDebounceSeconds"
                label={t.aiConfig.debounceLabel}
                error={errors.messageDebounceSeconds?.message}
                description={t.aiConfig.debounceHint}
              >
                <div className="flex items-center gap-2">
                  <MessagesSquareIcon
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    {...fieldA11y('messageDebounceSeconds', errors.messageDebounceSeconds?.message)}
                    type="number"
                    inputMode="numeric"
                    min={MESSAGE_DEBOUNCE_MIN_SECONDS}
                    max={MESSAGE_DEBOUNCE_MAX_SECONDS}
                    step={1}
                    className="w-full sm:w-32"
                    disabled={readOnly}
                    {...form.register('messageDebounceSeconds', { valueAsNumber: true })}
                  />
                  <span className="text-sm text-muted-foreground">{t.aiConfig.debounceUnit}</span>
                </div>
              </FormField>
            </div>
            <div className="grid min-w-0 gap-3 rounded-md border px-3 py-2">
              <FormField
                id="humanReplyPauseMinutes"
                label={t.aiConfig.humanPauseLabel}
                description={t.aiConfig.humanPauseHint}
              >
                <div className="flex items-center gap-2">
                  <PauseCircleIcon
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Controller
                    control={form.control}
                    name="humanReplyPauseMinutes"
                    render={({ field }) => (
                      <Select
                        value={String(field.value)}
                        onValueChange={(v) => {
                          field.onChange(Number(v));
                        }}
                        disabled={readOnly}
                      >
                        <SelectTrigger id="humanReplyPauseMinutes" className="w-full sm:w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {pauseOptions(field.value).map((m) => (
                            <SelectItem key={m} value={String(m)}>
                              {fmt(t.aiConfig.humanPauseOption, { n: m })}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </div>
              </FormField>
            </div>
            <ToggleRow
              id="visionEnabled"
              icon={EyeIcon}
              label={t.aiConfig.visionLabel}
              hint={t.aiConfig.visionHint}
              control={switchField('visionEnabled')}
            />
            <ToggleRow
              id="voiceReplyEnabled"
              icon={AudioLinesIcon}
              label={t.aiConfig.voiceReplyLabel}
              hint={t.aiConfig.voiceReplyHint}
              control={switchField('voiceReplyEnabled')}
            >
              {voiceReplyEnabled && (
                <FormField id="voiceId" label={t.aiConfig.voiceId}>
                  <Controller
                    control={form.control}
                    name="voiceId"
                    render={({ field }) => (
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={readOnly}
                      >
                        <SelectTrigger id="voiceId" className="w-full sm:w-48">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {TTS_VOICE_IDS.map((v) => (
                            <SelectItem key={v} value={v} className="capitalize">
                              {v}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </FormField>
              )}
            </ToggleRow>
            <ToggleRow
              id="smartFollowUpEnabled"
              icon={MessageCircleHeartIcon}
              label={t.aiConfig.followUpLabel}
              hint={t.aiConfig.followUpHint}
              control={switchField('smartFollowUpEnabled')}
            >
              {smartFollowUpEnabled && (
                <FormField
                  id="followUpDelayMinutes"
                  label={t.aiConfig.followUpDelay}
                  error={errors.followUpDelayMinutes?.message}
                  description={t.aiConfig.followUpDelayHint}
                >
                  <Input
                    {...fieldA11y('followUpDelayMinutes', errors.followUpDelayMinutes?.message)}
                    type="number"
                    inputMode="numeric"
                    min={FOLLOW_UP_DELAY_MIN_MINUTES}
                    max={FOLLOW_UP_DELAY_MAX_MINUTES}
                    step={5}
                    className="w-full sm:w-48"
                    disabled={readOnly}
                    {...form.register('followUpDelayMinutes', { valueAsNumber: true })}
                  />
                </FormField>
              )}
            </ToggleRow>
            <ToggleRow
              id="reviewBoosterEnabled"
              icon={StarIcon}
              label={t.aiConfig.reviewLabel}
              hint={t.aiConfig.reviewHint}
              control={switchField('reviewBoosterEnabled')}
            >
              {reviewBoosterEnabled && (
                <FormField
                  id="reviewUrl"
                  label={t.aiConfig.reviewUrl}
                  error={errors.reviewUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl}
                  description={t.aiConfig.reviewUrlHint}
                >
                  <Input
                    {...fieldA11y(
                      'reviewUrl',
                      errors.reviewUrl === undefined ? undefined : t.aiConfig.invalidMapsUrl,
                    )}
                    type="url"
                    inputMode="url"
                    placeholder="https://g.page/r/…/review"
                    disabled={readOnly}
                    {...form.register('reviewUrl')}
                  />
                </FormField>
              )}
            </ToggleRow>
          </CardContent>
        </Card>

        {canManage ? (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              disabled={!isDirty || update.isPending}
              onClick={() => {
                setClearSecret(false);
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
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t.aiConfig.managersOnly}</p>
        )}
      </div>
    </form>
  );
}
