'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type RegisterFormValues,
  type RegisterRequest,
  RegisterRequestSchema,
} from '@stratosfera/shared';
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
import { useRegister } from '@/hooks/use-session';
import { applyServerErrors } from './apply-server-errors';

const FIELDS = ['workspaceName', 'fullName', 'email', 'password'] as const;

export function RegisterForm() {
  const register = useRegister();
  const [formError, setFormError] = useState('');
  const form = useForm<RegisterFormValues, unknown, RegisterRequest>({
    resolver: zodResolver(RegisterRequestSchema),
    defaultValues: { workspaceName: '', fullName: '', email: '', password: '' },
  });
  const { errors } = form.formState;

  const onSubmit = (values: RegisterRequest) => {
    setFormError('');
    register.mutate(values, {
      onError: (err) => {
        setFormError(applyServerErrors(err, FIELDS, form.setError));
      },
    });
  };

  const busy = register.isPending || register.isSuccess;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Create your workspace</CardTitle>
        <CardDescription>
          Set up your AI administrator in minutes. Armenian, Russian and English out of the box.
        </CardDescription>
      </CardHeader>
      <form
        noValidate
        onSubmit={(e) => {
          void form.handleSubmit(onSubmit)(e);
        }}
      >
        <CardContent className="grid gap-4">
          <FormField id="workspaceName" label="Business name" error={errors.workspaceName?.message}>
            <Input
              {...fieldA11y('workspaceName', errors.workspaceName?.message)}
              autoComplete="organization"
              placeholder="Aura Beauty Studio"
              autoFocus
              disabled={busy}
              {...form.register('workspaceName')}
            />
          </FormField>
          <FormField id="fullName" label="Your name" error={errors.fullName?.message}>
            <Input
              {...fieldA11y('fullName', errors.fullName?.message)}
              autoComplete="name"
              disabled={busy}
              {...form.register('fullName')}
            />
          </FormField>
          <FormField id="email" label="Work email" error={errors.email?.message}>
            <Input
              {...fieldA11y('email', errors.email?.message)}
              type="email"
              autoComplete="email"
              disabled={busy}
              {...form.register('email')}
            />
          </FormField>
          <FormField
            id="password"
            label="Password"
            error={errors.password?.message}
            description="At least 8 characters, including a letter and a number."
          >
            <Input
              {...fieldA11y('password', errors.password?.message)}
              type="password"
              autoComplete="new-password"
              disabled={busy}
              {...form.register('password')}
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
        </CardContent>
        <CardFooter className="mt-6 flex-col gap-3">
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Loader2Icon className="animate-spin" aria-hidden="true" />}
            {busy ? 'Creating workspace…' : 'Create workspace'}
          </Button>
          <p className="text-sm text-muted-foreground">
            Already have an account?{' '}
            <Link href="/login" className="font-medium text-primary hover:underline">
              Sign in
            </Link>
          </p>
        </CardFooter>
      </form>
    </Card>
  );
}
