import { withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type AvailabilityQuery,
  type HourlySlot,
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  addLocalDays,
  computeHourlyAvailability,
  computeMultiDayAvailability,
  computeStay,
  isSupportedCurrency,
  parseLocalDate,
  zonedDateTimeToUtc,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import type { CalendarConnectionService } from '../calendar/calendar-connection.service';
import {
  loadBookingContext,
  loadDbBusy,
  loadGoogleBusy,
  mergeBusy,
  toAvailabilityResource,
  widen,
} from './booking-context';
import { multiDayRejection } from './booking-errors';

/** Nearest-open-days scan limits (kept small: one FreeBusy + one DB query in total). */
export const ALTERNATIVE_DAYS_SCAN = 5;
export const ALTERNATIVE_DAYS_MAX_RESULTS = 3;

export interface AlternativeDay {
  date: string;
  slots: HourlySlot[];
}

export interface AlternativeDaysQuery {
  serviceId: string;
  /** The requested (full / closed) date; the scan starts the next day. */
  fromDate: string;
  partySize?: number;
}

export interface AvailabilityServiceDeps {
  calendarService: CalendarConnectionService;
  logger: Logger;
  now: () => Date;
}

export function createAvailabilityService(deps: AvailabilityServiceDeps) {
  const { calendarService, logger, now } = deps;

  return {
    /**
     * No transaction is held across the Google call: (1) short TX loads
     * context, (2) FreeBusy outside TX, (3) short TX loads DB bookings.
     */
    async getAvailability(
      tenantId: string,
      query: AvailabilityQuery,
      correlationId: string,
    ): Promise<AvailabilityResponse> {
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadBookingContext(tx, tenantId, query.serviceId),
      );
      let resources = ctx.resources;
      if (query.resourceId !== undefined) {
        resources = resources.filter((r) => r.id === query.resourceId);
        if (resources.length === 0) throw new AppError('NOT_FOUND', 'Resource not found');
      }
      const { checkIn, checkOut, date } = query;
      let window: { start: Date; end: Date };
      let hourlyDate = '';
      if (checkIn !== undefined && checkOut !== undefined) {
        // Reject impossible stays before any I/O.
        const stay = computeStay(checkIn, checkOut);
        if (!stay.ok) throw multiDayRejection(stay.reason);
        window = {
          start: zonedDateTimeToUtc(checkIn, ctx.settings.checkInTime, ctx.timezone),
          end: zonedDateTimeToUtc(checkOut, ctx.settings.checkOutTime, ctx.timezone),
        };
      } else if (date !== undefined && parseLocalDate(date) !== null) {
        hourlyDate = date;
        window = widen(
          {
            start: zonedDateTimeToUtc(date, '00:00', ctx.timezone),
            end: zonedDateTimeToUtc(addLocalDays(date, 1), '00:00', ctx.timezone),
          },
          ctx.settings.bufferMinutes,
        );
      } else {
        throw new AppError('VALIDATION_ERROR', 'Invalid date', {
          fieldErrors: { date: ['Use a real calendar date (YYYY-MM-DD)'] },
        });
      }

      const google = await loadGoogleBusy(calendarService, logger, {
        tenantId,
        resources,
        window,
        timezone: ctx.timezone,
        correlationId,
      });
      const db = await withTenantContext(tenantId, (tx) =>
        loadDbBusy(
          tx,
          tenantId,
          resources.map((r) => r.id),
          window,
        ),
      );
      const busy = mergeBusy(db, google);
      const resourceDtos = resources.map(toAvailabilityResource);

      if (checkIn !== undefined && checkOut !== undefined) {
        const currency = ctx.service.currency;
        if (!isSupportedCurrency(currency)) {
          throw new AppError('VALIDATION_ERROR', 'Service currency is not supported');
        }
        const result = computeMultiDayAvailability({
          checkInDate: checkIn,
          checkOutDate: checkOut,
          checkInTime: ctx.settings.checkInTime,
          checkOutTime: ctx.settings.checkOutTime,
          timezone: ctx.timezone,
          now: now(),
          resources: resourceDtos,
          busyIntervalsByResource: busy,
          ...(query.adults !== undefined && { adultsCount: query.adults }),
          ...(query.children !== undefined && { childrenCount: query.children }),
          unitPriceMinor: ctx.service.priceMinor,
        });
        if (!result.ok) throw multiDayRejection(result.reason);
        return AvailabilityResponseSchema.parse({
          mode: 'MULTI_DAY',
          checkInDate: checkIn,
          checkOutDate: checkOut,
          timezone: ctx.timezone,
          startAt: result.startAt,
          endAt: result.endAt,
          nightsCount: result.nightsCount,
          totalPriceMinor: result.totalPriceMinor,
          currency,
          available: result.resourceIds.length > 0,
          resourceIds: result.resourceIds,
          resources: resourceDtos,
        });
      }

      const mode = ctx.settings.bookingMode === 'TABLE' ? 'TABLE' : 'HOURLY';
      const result = computeHourlyAvailability({
        date: hourlyDate,
        timezone: ctx.timezone,
        businessHours: ctx.settings.businessHours,
        durationMinutes: ctx.service.durationMinutes,
        bufferMinutes: ctx.settings.bufferMinutes,
        now: now(),
        resources: resourceDtos,
        busyIntervalsByResource: busy,
        is24x7: ctx.settings.is24x7,
        ...(query.partySize !== undefined && { partySize: query.partySize }),
      });
      return AvailabilityResponseSchema.parse({
        mode,
        date: hourlyDate,
        timezone: ctx.timezone,
        closed: result.closed,
        durationMinutes: ctx.service.durationMinutes,
        slots: result.slots,
        resources: resourceDtos,
      });
    },

    /**
     * Nearest open days after a full / closed `fromDate` (HOURLY / TABLE):
     * scans up to `maxDays` calendar days and stops at `maxResults` days with
     * free slots. Latency stays flat: one context TX, ONE Google FreeBusy call
     * and ONE DB busy query over the whole window, then pure per-day math.
     */
    async findAlternativeDays(
      tenantId: string,
      query: AlternativeDaysQuery,
      correlationId: string,
      limits: { maxDays?: number; maxResults?: number } = {},
    ): Promise<AlternativeDay[]> {
      const maxDays = limits.maxDays ?? ALTERNATIVE_DAYS_SCAN;
      const maxResults = limits.maxResults ?? ALTERNATIVE_DAYS_MAX_RESULTS;
      if (parseLocalDate(query.fromDate) === null || maxDays <= 0 || maxResults <= 0) return [];
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadBookingContext(tx, tenantId, query.serviceId),
      );
      if (ctx.settings.bookingMode === 'MULTI_DAY') return [];
      const firstDay = addLocalDays(query.fromDate, 1);
      const days = Array.from({ length: maxDays }, (_, i) => addLocalDays(firstDay, i));
      const window = widen(
        {
          start: zonedDateTimeToUtc(firstDay, '00:00', ctx.timezone),
          // + duration: 24/7 slots that start late may run past midnight.
          end: new Date(
            zonedDateTimeToUtc(addLocalDays(firstDay, maxDays), '00:00', ctx.timezone).getTime() +
              ctx.service.durationMinutes * 60_000,
          ),
        },
        ctx.settings.bufferMinutes,
      );
      const resources = ctx.resources;
      const google = await loadGoogleBusy(calendarService, logger, {
        tenantId,
        resources,
        window,
        timezone: ctx.timezone,
        correlationId,
      });
      const db = await withTenantContext(tenantId, (tx) =>
        loadDbBusy(
          tx,
          tenantId,
          resources.map((r) => r.id),
          window,
        ),
      );
      const busy = mergeBusy(db, google);
      const resourceDtos = resources.map(toAvailabilityResource);
      const nowValue = now();
      const found: AlternativeDay[] = [];
      for (const date of days) {
        const result = computeHourlyAvailability({
          date,
          timezone: ctx.timezone,
          businessHours: ctx.settings.businessHours,
          durationMinutes: ctx.service.durationMinutes,
          bufferMinutes: ctx.settings.bufferMinutes,
          now: nowValue,
          resources: resourceDtos,
          busyIntervalsByResource: busy,
          is24x7: ctx.settings.is24x7,
          ...(query.partySize !== undefined && { partySize: query.partySize }),
        });
        if (result.slots.length > 0) found.push({ date, slots: result.slots });
        if (found.length >= maxResults) break;
      }
      return found;
    },
  };
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;
