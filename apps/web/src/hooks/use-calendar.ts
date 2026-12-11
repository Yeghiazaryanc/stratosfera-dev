'use client';

import {
  CalendarListResponseSchema,
  ConnectUrlResponseSchema,
  GoogleCalendarStatusSchema,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const BASE = '/api/v1/integrations/google';

export function useCalendarStatus() {
  return useQuery({
    queryKey: queryKeys.calendarStatus,
    queryFn: ({ signal }) => apiJson(`${BASE}/status`, GoogleCalendarStatusSchema, { signal }),
  });
}

/** Managers only, and only once connected (the API answers 409 otherwise). */
export function useCalendarList(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.calendarList,
    enabled,
    queryFn: ({ signal }) => apiJson(`${BASE}/calendars`, CalendarListResponseSchema, { signal }),
  });
}

/** Resolves the consent URL; the caller navigates the whole window to it. */
export function useCalendarConnectUrl() {
  return useMutation({
    mutationFn: () => apiJson(`${BASE}/connect-url`, ConnectUrlResponseSchema, { method: 'POST' }),
  });
}

function useInvalidateCalendar() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['calendar'] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
    ]);
}

export function useSelectCalendar() {
  const invalidate = useInvalidateCalendar();
  return useMutation({
    mutationFn: (calendarId: string) =>
      apiJson(`${BASE}/calendar`, GoogleCalendarStatusSchema, {
        method: 'PATCH',
        body: { calendarId },
      }),
    onSuccess: invalidate,
  });
}

export function useDisconnectCalendar() {
  const invalidate = useInvalidateCalendar();
  return useMutation({
    mutationFn: () => apiJson(BASE, GoogleCalendarStatusSchema, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}
