'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { NewPasswordSchema } from '@stratosfera/shared';
import { CheckCircle2Icon, Loader2Icon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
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
import { useResetPassword } from '@/hooks/use-session';
import { errorMessage, isApiError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n/context';
import { localizeAuthError } from './auth-validation';

/** Same strength rules as registration, plus a matching confirmation. */
const ResetPasswordFormSchema = z
  .object({
    password: NewPasswordSchema,
    confirmPassword: z.string().min(1),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    error: 'Passwords do not match',
  });
type ResetPasswordFormValues = z.input<typeof ResetPasswordFormSchema>;
type ResetPasswordFormOutput = z.output<typeof ResetPasswordFormSchema>;

type FormProblem = { kind: 'none' } | { kind: 'expired' } | { kind: 'other'; message: string };

/** Shown for a missing / malformed `?token=` (validated on the server page). */
export function InvalidResetLink() {
  const { t } = useI18n();
  return (
    <Card>
      <CardHeader>
        <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <TriangleAlertIcon className="size-5" aria-hidden="true" />
        </div>
        <CardTitle className="text-xl">{t.auth.invalidLinkTitle}</CardTitle>
        <CardDescription>{t.auth.invalidLinkDescription}</CardDescription>
      </CardHeader>
      <CardFooter className="mt-2 flex-col gap-3">
        <Button asChild className="w-full">
          <Link href="/forgot-password">{t.auth.requestNewLink}</Link>
        </Button>
        <Link
          href="/login"
          className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline md:min-h-8"
        >
          {t.auth.backToSignIn}
        </Link>
      </CardFooter>
    </Card>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const { t } = useI18n();
  const resetPassword = useResetPassword();
  const [problem, setProblem] = useState<FormProblem>({ kind: 'none' });
  const form = useForm<ResetPasswordFormValues, unknown, ResetPasswordFormOutput>({
    resolver: zodResolver(ResetPasswordFormSchema),
    defaultValues: { password: '', confirmPassword: '' },
  });
  const { errors } = form.formState;
  const passwordError = localizeAuthError(errors.password, 'password', t);
  const confirmError = localizeAuthError(errors.confirmPassword, 'confirmPassword', t);

  const onSubmit = (values: ResetPasswordFormOutput) => {
    setProblem({ kind: 'none' });
    resetPassword.mutate(
      { token, password: values.password },
      {
        onError: (err) => {
          if (isApiError(err) && err.code === 'INVALID_OR_EXPIRED_TOKEN') {
            setProblem({ kind: 'expired' });
            return;
          }
          if (isApiError(err) && err.code === 'RATE_LIMITED') {
            setProblem({ kind: 'other', message: t.auth.tooManyAttempts });
            return;
          }
          const serverPassword = isApiError(err) ? err.fieldErrors?.password?.[0] : undefined;
          if (serverPassword !== undefined) {
            form.setError('password', { type: 'server', message: serverPassword });
            return;
          }
          setProblem({ kind: 'other', message: errorMessage(err) });
        },
      },
    );
  };

  if (resetPassword.isSuccess) {
    return (
      <Card>
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
            <CheckCircle2Icon className="size-5" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl">{t.auth.resetSuccessTitle}</CardTitle>
          <CardDescription role="status">{t.auth.resetSuccessDescription}</CardDescription>
        </CardHeader>
        <CardFooter className="mt-2">
          <Button asChild className="w-full">
            <Link href="/login">{t.auth.signIn}</Link>
          </Button>
        </CardFooter>
      </Card>
    );
  }

  const busy = resetPassword.isPending;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{t.auth.resetTitle}</CardTitle>
        <CardDescription>{t.auth.resetDescription}</CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
        aria-describedby={problem.kind === 'none' ? undefined : 'reset-form-error'}
      >
        <CardContent className="grid gap-4">
          <FormField
            id="password"
            label={t.auth.newPassword}
            error={passwordError}
            description={t.auth.passwordHint}
          >
            <Input
              {...fieldA11y('password', passwordError)}
              type="password"
              autoComplete="new-password"
              autoFocus
              disabled={busy}
              {...form.register('password')}
            />
          </FormField>
          <FormField id="confirmPassword" label={t.auth.confirmPassword} error={confirmError}>
            <Input
              {...fieldA11y('confirmPassword', confirmError)}
              type="password"
              autoComplete="new-password"
              disabled={busy}
              {...form.register('confirmPassword')}
            />
          </FormField>
          {problem.kind !== 'none' && (
            <div
              id="reset-form-error"
              role="alert"
              className="space-y-1 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <p>{problem.kind === 'expired' ? t.auth.expiredLinkError : problem.message}</p>
              {problem.kind === 'expired' && (
                <Link href="/forgot-password" className="font-medium underline">
                  {t.auth.requestNewLink}
                </Link>
              )}
            </div>
          )}
        </CardContent>
        <CardFooter className="mt-6 flex-col gap-3">
          <Button type="submit" className="w-full" disabled={busy || problem.kind === 'expired'}>
            {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {busy ? t.auth.resettingPassword : t.auth.resetPassword}
          </Button>
          <Link
            href="/login"
            className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline md:min-h-8"
          >
            {t.auth.backToSignIn}
          </Link>
        </CardFooter>
      </form>
    </Card>
  );
}
