'use client';

import {
  type LoginRequest,
  type MeResponse,
  MeResponseSchema,
  type RegisterRequest,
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
    router.replace('/sandbox');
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
