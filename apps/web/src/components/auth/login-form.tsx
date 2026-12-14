'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginFormValues, type LoginRequest, LoginRequestSchema } from '@stratosfera/shared';
import { Loader2Icon } from 'lucide-react';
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
import { useLogin } from '@/hooks/use-session';
import { useI18n } from '@/lib/i18n/context';
import { applyServerErrors } from './apply-server-errors';

export function LoginForm() {
  const { t } = useI18n();
  const login = useLogin();
  const [formError, setFormError] = useState('');
  const form = useForm<LoginFormValues, unknown, LoginRequest>({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: { email: '', password: '' },
  });
  const { errors } = form.formState;

  const onSubmit = (values: LoginRequest) => {
    setFormError('');
    login.mutate(values, {
      onError: (err) => {
        setFormError(applyServerErrors(err, ['email', 'password'], form.setError));
      },
    });
  };

  const busy = login.isPending || login.isSuccess;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{t.auth.signInTitle}</CardTitle>
        <CardDescription>{t.auth.signInDescription}</CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
        aria-describedby={formError === '' ? undefined : 'login-form-error'}
      >
        <CardContent className="grid gap-4">
          <FormField id="email" label={t.auth.email} error={errors.email?.message}>
            <Input
              {...fieldA11y('email', errors.email?.message)}
              type="email"
              autoComplete="email"
              autoFocus
              disabled={busy}
              {...form.register('email')}
            />
          </FormField>
          <FormField id="password" label={t.auth.password} error={errors.password?.message}>
            <Input
              {...fieldA11y('password', errors.password?.message)}
              type="password"
              autoComplete="current-password"
              disabled={busy}
              {...form.register('password')}
            />
          </FormField>
          <div className="-mt-2 flex justify-end">
            <Link
              href="/forgot-password"
              className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline md:min-h-8"
            >
              {t.auth.forgotPasswordLink}
            </Link>
          </div>
          {formError !== '' && (
            <p
              id="login-form-error"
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
            {busy ? t.auth.signingIn : t.auth.signIn}
          </Button>
          <p className="text-sm text-muted-foreground">
            {t.auth.newHere}{' '}
            <Link href="/register" className="font-medium text-primary hover:underline">
              {t.auth.createWorkspaceLink}
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
