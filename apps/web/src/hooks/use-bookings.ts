'use client';

import {
  type AvailabilityQuery,
  AvailabilityResponseSchema,
  type BookingDto,
  BookingPageSchema,
  BookingSchema,
  type BookingStatus,
  type CreateBookingRequest,
  type RescheduleBookingRequest,
} from '@stratosfera/shared';
import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

const PAGE_SIZE = 25;

export type BookingFilter = 'upcoming' | 'all' | 'cancelled';

interface ListParams {
  status?: BookingStatus;
  order: 'asc' | 'desc';
  from?: string;
}

function listParams(filter: BookingFilter, nowIso: string): ListParams {
  switch (filter) {
    case 'upcoming':
      return { status: 'CONFIRMED', order: 'asc', from: nowIso };
    case 'cancelled':
      return { status: 'CANCELLED', order: 'desc' };
    case 'all':
      return { order: 'desc' };
  }
}

/**
 * `nowIso` is captured by the caller once per mount, so the query key stays
 * stable across renders (a fresh `new Date()` here would refetch forever).
 */
export function useBookings(filter: BookingFilter, nowIso: string) {
  return useInfiniteQuery({
    queryKey: queryKeys.bookingList(filter),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const p = listParams(filter, nowIso);
      const params = new URLSearchParams({ limit: String(PAGE_SIZE), order: p.order });
      if (p.status !== undefined) params.set('status', p.status);
      if (p.from !== undefined) params.set('from', p.from);
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiJson(`/api/v1/bookings?${params.toString()}`, BookingPageSchema, { signal });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

function availabilityParams(query: AvailabilityQuery): URLSearchParams {
  const params = new URLSearchParams({ serviceId: query.serviceId });
  const optional: readonly (keyof AvailabilityQuery)[] = [
    'date',
    'checkIn',
    'checkOut',
    'resourceId',
    'partySize',
    'adults',
    'children',
    'quantity',
  ];
  for (const key of optional) {
    const value = query[key];
    if (value !== undefined) params.set(key, String(value));
  }
  return params;
}

/**
 * Disabled until the caller has a complete query (service + date or stay).
 * No `keepPreviousData`: slots of the previous date would stay bookable while
 * the new date loads.
 */
export function availabilityQueryOptions(query: AvailabilityQuery | null) {
  const qs = query === null ? '' : availabilityParams(query).toString();
  return queryOptions({
    queryKey: queryKeys.availability(qs),
    enabled: query !== null,
    staleTime: 0,
    queryFn: ({ signal }) =>
      apiJson(`/api/v1/bookings/availability?${qs}`, AvailabilityResponseSchema, { signal }),
  });
}

export function useAvailability(query: AvailabilityQuery | null) {
  return useQuery(availabilityQueryOptions(query));
}

function useInvalidateBookings() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.bookings }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardSummary }),
    ]);
}

export function useCreateBooking() {
  const invalidate = useInvalidateBookings();
  return useMutation({
    mutationFn: (input: CreateBookingRequest) =>
      apiJson('/api/v1/bookings', BookingSchema, { method: 'POST', body: input }),
    onSettled: invalidate,
  });
}

export function useRescheduleBooking() {
  const invalidate = useInvalidateBookings();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: RescheduleBookingRequest }) =>
      apiJson(`/api/v1/bookings/${id}/reschedule`, BookingSchema, { method: 'PATCH', body: patch }),
    onSettled: invalidate,
  });
}

export function useCancelBooking() {
  const invalidate = useInvalidateBookings();
  return useMutation({
    mutationFn: (booking: BookingDto) =>
      apiJson(`/api/v1/bookings/${booking.id}/cancel`, BookingSchema, {
        method: 'PATCH',
        body: {},
      }),
    onSettled: invalidate,
  });
}
