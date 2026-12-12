'use client';

import {
  type ChannelsResponse,
  ConnectInstagramRequestSchema,
  ConnectWhatsAppRequestSchema,
} from '@stratosfera/shared';
import { FlaskConicalIcon, KeyRoundIcon, Loader2Icon } from 'lucide-react';
import { type SyntheticEvent, useState } from 'react';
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
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useConnectInstagram, useConnectWhatsApp } from '@/hooks/use-channels';
import { errorMessage } from '@/lib/api-client';
import type { Dictionary } from '@/lib/i18n/dictionaries';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { FacebookSdkError, launchInstagramLogin, launchWhatsAppSignup } from './facebook-sdk';

type Channel = 'WHATSAPP' | 'INSTAGRAM';

interface ManualFields {
  accessToken: string;
  wabaId: string;
  phoneNumberId: string;
  igAccountId: string;
  displayName: string;
}

const EMPTY: ManualFields = {
  accessToken: '',
  wabaId: '',
  phoneNumberId: '',
  igAccountId: '',
  displayName: '',
};

type FieldErrors = Partial<Record<keyof ManualFields, string>>;

function fieldErrorsFrom(
  issues: readonly { path: readonly PropertyKey[] }[],
  t: Dictionary,
): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const [key] = issue.path;
    if (key === 'accessToken') errors.accessToken = t.channels.tokenTooShort;
    if (key === 'wabaId' || key === 'phoneNumberId' || key === 'igAccountId') {
      errors[key] = t.channels.numericId;
    }
    if (key === 'displayName') errors.displayName = t.common.couldNotSave;
  }
  return errors;
}

export function ConnectDialog({
  channel,
  open,
  onOpenChange,
  config,
}: {
  channel: Channel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ChannelsResponse;
}) {
  const { t } = useI18n();
  const connectWa = useConnectWhatsApp();
  const connectIg = useConnectInstagram();
  const [fields, setFields] = useState<ManualFields>(EMPTY);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [coexistence, setCoexistence] = useState(true);
  const [popupOpen, setPopupOpen] = useState(false);
  const pending = connectWa.isPending || connectIg.isPending || popupOpen;
  const isWa = channel === 'WHATSAPP';
  const channelName = isWa ? t.channels.whatsappTitle : t.channels.instagramTitle;
  const demo = config.metaMode === 'mock';
  const signup = config.embeddedSignupConfig;

  const close = () => {
    if (pending) return;
    setFields(EMPTY);
    setErrors({});
    onOpenChange(false);
  };

  const onConnected = () => {
    toast.success(fmt(t.channels.connectedToast, { channel: channelName }));
    setFields(EMPTY);
    setErrors({});
    onOpenChange(false);
  };

  const onFailed = (err: unknown) => {
    toast.error(t.common.couldNotSave, { description: errorMessage(err) });
  };

  const connectMock = () => {
    if (pending) return;
    if (isWa)
      connectWa.mutate(
        { method: 'mock', coexistence },
        { onSuccess: onConnected, onError: onFailed },
      );
    else connectIg.mutate({ method: 'mock' }, { onSuccess: onConnected, onError: onFailed });
  };

  const connectWithFacebook = async () => {
    if (pending || signup === null) return;
    setPopupOpen(true);
    try {
      if (isWa) {
        const result = await launchWhatsAppSignup(signup, coexistence);
        setPopupOpen(false);
        connectWa.mutate(
          { method: 'embedded_signup', coexistence, ...result },
          { onSuccess: onConnected, onError: onFailed },
        );
      } else {
        const code = await launchInstagramLogin(signup);
        setPopupOpen(false);
        connectIg.mutate({ method: 'oauth', code }, { onSuccess: onConnected, onError: onFailed });
      }
    } catch (err: unknown) {
      setPopupOpen(false);
      if (!(err instanceof FacebookSdkError)) throw err;
      toast.error(err.reason === 'cancelled' ? t.channels.signupCancelled : t.channels.sdkFailed);
    }
  };

  const submitManual = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const displayName = fields.displayName.trim() === '' ? undefined : fields.displayName;
    if (isWa) {
      const parsed = ConnectWhatsAppRequestSchema.safeParse({
        method: 'manual',
        accessToken: fields.accessToken,
        wabaId: fields.wabaId,
        phoneNumberId: fields.phoneNumberId,
        coexistence,
        ...(displayName !== undefined && { displayName }),
      });
      if (!parsed.success) {
        setErrors(fieldErrorsFrom(parsed.error.issues, t));
        return;
      }
      setErrors({});
      connectWa.mutate(parsed.data, { onSuccess: onConnected, onError: onFailed });
      return;
    }
    const parsed = ConnectInstagramRequestSchema.safeParse({
      method: 'manual',
      accessToken: fields.accessToken,
      igAccountId: fields.igAccountId,
      ...(displayName !== undefined && { displayName }),
    });
    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error.issues, t));
      return;
    }
    setErrors({});
    connectIg.mutate(parsed.data, { onSuccess: onConnected, onError: onFailed });
  };

  const set = (key: keyof ManualFields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
  };

  const textField = (
    key: keyof ManualFields,
    label: string,
    description?: string,
    secret = false,
  ) => (
    <FormField
      id={`connect-${key}`}
      label={label}
      error={errors[key]}
      {...(description !== undefined && { description })}
    >
      <Input
        {...fieldA11y(`connect-${key}`, errors[key])}
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        inputMode={key === 'accessToken' || key === 'displayName' ? 'text' : 'numeric'}
        value={fields[key]}
        disabled={pending}
        onChange={(e) => {
          set(key)(e.target.value);
        }}
      />
    </FormField>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isWa ? t.channels.connectWhatsAppTitle : t.channels.connectInstagramTitle}
          </DialogTitle>
          <DialogDescription>{t.channels.connectDescription}</DialogDescription>
        </DialogHeader>

        {isWa && (
          <div className="flex items-start justify-between gap-3 rounded-md border px-3 py-2">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="connect-coexistence">{t.channels.coexistenceLabel}</Label>
              <p className="text-xs text-muted-foreground">{t.channels.coexistenceHint}</p>
            </div>
            <Switch
              id="connect-coexistence"
              checked={coexistence}
              onCheckedChange={setCoexistence}
              disabled={pending}
            />
          </div>
        )}

        {demo ? (
          <div className="space-y-2 rounded-md border border-dashed p-3">
            <p className="text-sm text-muted-foreground">{t.channels.methodMockHint}</p>
            <Button className="w-full" onClick={connectMock} disabled={pending}>
              {pending ? (
                <Loader2Icon className="animate-spin" aria-hidden="true" />
              ) : (
                <FlaskConicalIcon aria-hidden="true" />
              )}
              {pending ? t.channels.connecting : t.channels.methodMock}
            </Button>
          </div>
        ) : (
          <>
            {signup !== null && (
              <div className="space-y-2">
                <Button
                  className="w-full"
                  onClick={() => void connectWithFacebook()}
                  disabled={pending}
                >
                  {pending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                  {pending ? t.channels.connecting : t.channels.methodEmbedded}
                </Button>
                <p className="text-xs text-muted-foreground">{t.channels.methodEmbeddedHint}</p>
              </div>
            )}
            <form className="grid gap-3 border-t pt-3" onSubmit={submitManual} noValidate>
              <p className="flex items-center gap-1.5 text-sm font-medium">
                <KeyRoundIcon className="size-4" aria-hidden="true" /> {t.channels.methodManual}
              </p>
              {textField(
                'accessToken',
                isWa ? t.channels.accessToken : t.channels.pageAccessToken,
                isWa ? t.channels.accessTokenHint : t.channels.pageAccessTokenHint,
                true,
              )}
              {isWa ? (
                <>
                  {textField('wabaId', t.channels.wabaIdLabel)}
                  {textField('phoneNumberId', t.channels.phoneNumberId)}
                </>
              ) : (
                textField('igAccountId', t.channels.igAccountId)
              )}
              {textField('displayName', t.channels.displayName)}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close} disabled={pending}>
                  {t.common.cancel}
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending && <Loader2Icon className="animate-spin" aria-hidden="true" />}
                  {pending ? t.channels.connecting : t.channels.connect}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
