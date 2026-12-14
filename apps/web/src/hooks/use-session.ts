'use client';

import {
  type ForgotPasswordInput,
  type LoginRequest,
  type MeResponse,
  MeResponseSchema,
  PasswordResetResponseSchema,
  type RegisterRequest,
  type ResetPasswordInput,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { apiJson, apiVoid } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: ({ signal }) => apiJson('/api/v1/auth/me', MeResponseSchema, { signal }),
    staleTime: 5 * 60_000,
  });
}

/**
 * Non-blocking "am I signed in?" probe for public pages (landing, legal).
 * A 401 is a normal answer here: no refresh attempt, no redirect to /login.
 */
export function usePublicSession() {
  return useQuery({
    queryKey: queryKeys.publicSession,
    queryFn: ({ signal }) =>
      apiJson('/api/v1/auth/me', MeResponseSchema, { signal, publicRequest: true }),
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** Current role, or null while loading. */
export function useCanManage(): boolean {
  const { data } = useMe();
  return data?.role === 'OWNER' || data?.role === 'ADMIN';
}

function useOnAuthenticated() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return (me: MeResponse) => {
    queryClient.clear();
    queryClient.setQueryData(queryKeys.me, me);
    router.replace('/dashboard');
  };
}

export function useLogin() {
  const onAuthenticated = useOnAuthenticated();
  return useMutation({
    mutationFn: (input: LoginRequest) =>
      apiJson('/api/v1/auth/login', MeResponseSchema, { method: 'POST', body: input }),
    onSuccess: onAuthenticated,
  });
}

export function useRegister() {
  const onAuthenticated = useOnAuthenticated();
  return useMutation({
    mutationFn: (input: RegisterRequest) =>
      apiJson('/api/v1/auth/register', MeResponseSchema, { method: 'POST', body: input }),
    onSuccess: onAuthenticated,
  });
}

/** Always resolves with the same generic body for any accepted email (anti-enumeration). */
export function useForgotPassword() {
  return useMutation({
    mutationFn: (input: ForgotPasswordInput) =>
      apiJson('/api/v1/auth/forgot-password', PasswordResetResponseSchema, {
        method: 'POST',
        body: input,
        publicRequest: true,
      }),
  });
}

/** On success every session is revoked server-side, so drop all cached state. */
export function useResetPassword() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ResetPasswordInput) =>
      apiJson('/api/v1/auth/reset-password', PasswordResetResponseSchema, {
        method: 'POST',
        body: input,
        publicRequest: true,
      }),
    onSuccess: () => {
      queryClient.clear();
    },
  });
}

export function useLogout() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () => apiVoid('/api/v1/auth/logout', { method: 'POST' }),
    onSettled: () => {
      queryClient.clear();
      router.replace('/login');
    },
  });
}
