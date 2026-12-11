'use client';

import {
  BookingResourceListSchema,
  BookingResourceSchema,
  type CreateBookingResourceRequest,
  type UpdateBookingResourceRequest,
} from '@stratosfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiJson } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

export function useBookingResources() {
  return useQuery({
    queryKey: queryKeys.bookingResources,
    queryFn: ({ signal }) =>
      apiJson('/api/v1/booking-resources', BookingResourceListSchema, { signal }),
  });
}

function useInvalidateResources() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.bookingResources }),
      queryClient.invalidateQueries({ queryKey: queryKeys.bookings }),
    ]);
}

export function useCreateBookingResource() {
  const invalidate = useInvalidateResources();
  return useMutation({
    mutationFn: (input: CreateBookingResourceRequest) =>
      apiJson('/api/v1/booking-resources', BookingResourceSchema, { method: 'POST', body: input }),
    onSuccess: invalidate,
  });
}

export function useUpdateBookingResource() {
  const invalidate = useInvalidateResources();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateBookingResourceRequest }) =>
      apiJson(`/api/v1/booking-resources/${id}`, BookingResourceSchema, {
        method: 'PATCH',
        body: patch,
      }),
    onSuccess: invalidate,
  });
}

export function useDeactivateBookingResource() {
  const invalidate = useInvalidateResources();
  return useMutation({
    mutationFn: (id: string) =>
      apiJson(`/api/v1/booking-resources/${id}`, BookingResourceSchema, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}
