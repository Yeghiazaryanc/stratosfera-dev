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
import { applyServerErrors } from './apply-server-errors';

export function LoginForm() {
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
        <CardTitle className="text-xl">Sign in</CardTitle>
        <CardDescription>Welcome back — manage your AI administrator.</CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
        aria-describedby={formError === '' ? undefined : 'login-form-error'}
      >
        <CardContent className="grid gap-4">
          <FormField id="email" label="Email" error={errors.email?.message}>
            <Input
              {...fieldA11y('email', errors.email?.message)}
              type="email"
              autoComplete="email"
              autoFocus
              disabled={busy}
              {...form.register('email')}
            />
          </FormField>
          <FormField id="password" label="Password" error={errors.password?.message}>
            <Input
              {...fieldA11y('password', errors.password?.message)}
              type="password"
              autoComplete="current-password"
              disabled={busy}
              {...form.register('password')}
            />
          </FormField>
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
            {busy ? 'Signing in…' : 'Sign in'}
          </Button>
          <p className="text-sm text-muted-foreground">
            New to Stratosfera?{' '}
            <Link href="/register" className="font-medium text-primary hover:underline">
              Create a workspace
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
