'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type AiConfig,
  BOOKING_BUFFER_MAX_MINUTES,
  BOOKING_MODES,
  BookingModeSchema,
  DayHoursSchema,
  FOLLOW_UP_DELAY_MAX_MINUTES,
  FOLLOW_UP_DELAY_MIN_MINUTES,
  HttpUrlSchema,
  LANGUAGE_CODES,
  LANGUAGE_LABELS,
  LLM_MODELS,
  LanguageCodeSchema,
  LlmModelSchema,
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
  EyeIcon,
  Loader2Icon,
  type LucideIcon,
  MessageCircleHeartIcon,
  StarIcon,
} from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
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
import { useUpdateAiConfig } from '@/hooks/use-ai-config';
import { errorMessage } from '@/lib/api-client';
import { formatInteger } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';

const optionalHttpUrl = z
  .string()
  .trim()
  .refine((v) => v === '' || HttpUrlSchema.safeParse(v).success, {
    error: 'Enter a valid http(s) link',
  });

const AiConfigFormSchema = z.object({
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
  supportedLanguages: z.array(LanguageCodeSchema).min(1, { error: 'Select at least one language' }),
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

function toFormValues(config: AiConfig): AiConfigFormValues {
  const llmModel = LlmModelSchema.safeParse(config.llmModel);
  const voiceId = TtsVoiceSchema.safeParse(config.voiceId);
  return {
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
  const switchField = (
    name: 'visionEnabled' | 'voiceReplyEnabled' | 'smartFollowUpEnabled' | 'reviewBoosterEnabled',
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

  const onSubmit = (values: AiConfigFormValues) => {
    update.mutate(
      {
        ...values,
        systemPromptOverride:
          values.systemPromptOverride.trim() === '' ? null : values.systemPromptOverride,
        fallbackMessage: values.fallbackMessage.trim() === '' ? null : values.fallbackMessage,
        businessAddress: values.businessAddress === '' ? null : values.businessAddress,
        googleMapsUrl: values.googleMapsUrl === '' ? null : values.googleMapsUrl,
        reviewUrl: values.reviewUrl === '' ? null : values.reviewUrl,
      },
      {
        onSuccess: () => {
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
                <div className="grid gap-2">
                  {LANGUAGE_CODES.map((code) => {
                    const checked = field.value.includes(code);
                    return (
                      <div
                        key={code}
                        className="flex min-w-0 items-center justify-between gap-3 rounded-md border px-3 py-2"
                      >
                        <Label htmlFor={`lang-${code}`} className="min-w-0">
                          {LANGUAGE_LABELS[code]}
                        </Label>
                        <Switch
                          id={`lang-${code}`}
                          checked={checked}
                          disabled={readOnly}
                          onCheckedChange={(next) => {
                            field.onChange(
                              next
                                ? LANGUAGE_CODES.filter(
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
                      <span className="text-sm text-muted-foreground sm:ml-auto">Closed</span>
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
