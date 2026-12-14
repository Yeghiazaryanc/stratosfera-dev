'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type ForgotPasswordFormValues,
  type ForgotPasswordInput,
  ForgotPasswordInputSchema,
} from '@stratosfera/shared';
import { ArrowLeftIcon, Loader2Icon, MailCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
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
import { useForgotPassword } from '@/hooks/use-session';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { localizeAuthError } from './auth-validation';

function BackToSignIn({ label }: { label: string }) {
  return (
    <Link
      href="/login"
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary hover:underline md:min-h-8"
    >
      <ArrowLeftIcon className="size-4" aria-hidden="true" />
      {label}
    </Link>
  );
}

export function ForgotPasswordForm() {
  const { t } = useI18n();
  const forgot = useForgotPassword();
  const [formError, setFormError] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const form = useForm<ForgotPasswordFormValues, unknown, ForgotPasswordInput>({
    resolver: zodResolver(ForgotPasswordInputSchema),
    defaultValues: { email: '' },
  });
  const emailError = localizeAuthError(form.formState.errors.email, 'email', t);

  const onSubmit = (values: ForgotPasswordInput) => {
    setFormError('');
    forgot.mutate(values, {
      onSuccess: () => {
        setSentTo(values.email);
      },
      onError: (err) => {
        setFormError(
          isApiError(err) && err.code === 'RATE_LIMITED'
            ? t.auth.tooManyAttempts
            : errorMessage(err),
        );
      },
    });
  };

  if (sentTo !== null) {
    return (
      <Card>
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
            <MailCheckIcon className="size-5" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl">{t.auth.checkInboxTitle}</CardTitle>
          <CardDescription className="break-words" role="status">
            {fmt(t.auth.checkInboxDescription, { email: sentTo })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{t.auth.checkSpamNote}</p>
        </CardContent>
        <CardFooter className="mt-6 flex-col gap-3">
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => {
              forgot.reset();
              setSentTo(null);
            }}
          >
            {t.auth.requestNewLink}
          </Button>
          <BackToSignIn label={t.auth.backToSignIn} />
        </CardFooter>
      </Card>
    );
  }

  const busy = forgot.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{t.auth.forgotTitle}</CardTitle>
        <CardDescription>{t.auth.forgotDescription}</CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
        aria-describedby={formError === '' ? undefined : 'forgot-form-error'}
      >
        <CardContent className="grid gap-4">
          <FormField id="email" label={t.auth.email} error={emailError}>
            <Input
              {...fieldA11y('email', emailError)}
              type="email"
              autoComplete="email"
              autoFocus
              disabled={busy}
              {...form.register('email')}
            />
          </FormField>
          {formError !== '' && (
            <p
              id="forgot-form-error"
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {formError}
            </p>
          )}
        </CardContent>
        <CardFooter className="mt-6 flex-col gap-3">
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {busy ? t.auth.sendingResetLink : t.auth.sendResetLink}
          </Button>
          <BackToSignIn label={t.auth.backToSignIn} />
        </CardFooter>
      </form>
    </Card>
  );
}
