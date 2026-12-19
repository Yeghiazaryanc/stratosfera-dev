import { withTenantContext } from '@stratosfera/db';
import {
  AppError,
  type AvailabilityQuery,
  type HourlySlot,
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  type ComboAvailabilityResult,
  addLocalDays,
  computeComboAvailability,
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
  type BookableService,
  loadBookingContext,
  loadCalendarBlocks,
  loadComboContext,
  loadDbBusy,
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
  quantity?: number;
}

export interface ComboAvailabilityQuery {
  /** 2–3 service ids in the order they are performed. */
  serviceIds: string[];
  /** Local dates to evaluate (requested day first, then fallbacks). */
  dates: string[];
  quantity?: number;
  partySize?: number;
}

export interface ComboAvailabilityView {
  mode: 'HOURLY' | 'TABLE';
  timezone: string;
  services: BookableService[];
  resourceNames: Map<string, string>;
  /** Same order as `query.dates`. */
  days: ComboAvailabilityResult[];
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
      const unitOptions = {
        serviceCategoryKey: ctx.service.categoryKey,
        ...(query.quantity !== undefined && { quantity: query.quantity }),
      };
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

      // Calendar blocks + DB usage of ALL active resources: category pools
      // span resources outside a `resourceId` filter.
      const google = await loadCalendarBlocks(calendarService, logger, {
        tenantId,
        resources: ctx.resources,
        window,
        timezone: ctx.timezone,
        correlationId,
      });
      const db = await withTenantContext(tenantId, (tx) =>
        loadDbBusy(
          tx,
          tenantId,
          ctx.resources.map((r) => r.id),
          window,
        ),
      );
      const busy = mergeBusy(db, google.busy);
      const resourceDtos = resources.map(toAvailabilityResource);
      const pools = {
        categoryPools: google.pools,
        allResources: ctx.resources.map(toAvailabilityResource),
      };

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
          ...unitOptions,
          ...pools,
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
          // Room not priced yet → no total at all (never a 0 quote).
          totalPriceMinor: ctx.service.priceStatus === 'UNSET' ? null : result.totalPriceMinor,
          priceStatus: ctx.service.priceStatus,
          currency,
          available: result.resourceIds.length > 0,
          closureOverlapped: result.closureOverlapped,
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
        ...unitOptions,
        ...pools,
      });
      return AvailabilityResponseSchema.parse({
        mode,
        date: hourlyDate,
        timezone: ctx.timezone,
        closed: result.closed,
        closedReason: result.closedReason,
        closureOverlapped: result.closureOverlapped,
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
      const google = await loadCalendarBlocks(calendarService, logger, {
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
      const busy = mergeBusy(db, google.busy);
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
          ...(query.quantity !== undefined && { quantity: query.quantity }),
          serviceCategoryKey: ctx.service.categoryKey,
          categoryPools: google.pools,
        });
        if (result.slots.length > 0) found.push({ date, slots: result.slots });
        if (found.length >= maxResults) break;
      }
      return found;
    },

    /**
     * Sequential combo slots for one or more local dates with ONE calendar
     * lookup and ONE DB busy query over the whole span (requested day plus
     * fallback days), then pure per-day planning.
     */
    async getComboAvailability(
      tenantId: string,
      query: ComboAvailabilityQuery,
      correlationId: string,
    ): Promise<ComboAvailabilityView> {
      const dates = query.dates.filter((d) => parseLocalDate(d) !== null);
      const first = dates[0];
      const last = dates.at(-1);
      if (first === undefined || last === undefined) {
        throw new AppError('VALIDATION_ERROR', 'Invalid date', {
          fieldErrors: { date: ['Use a real calendar date (YYYY-MM-DD)'] },
        });
      }
      const ctx = await withTenantContext(tenantId, (tx) =>
        loadComboContext(tx, tenantId, query.serviceIds),
      );
      if (ctx.settings.bookingMode === 'MULTI_DAY') {
        throw new AppError(
          'VALIDATION_ERROR',
          'Combo bookings are only available for appointments and table reservations',
        );
      }
      const total = ctx.services.reduce((sum, svc) => sum + svc.durationMinutes, 0);
      const window = widen(
        {
          start: zonedDateTimeToUtc(first, '00:00', ctx.timezone),
          // + chain length: 24/7 chains that start late may run past midnight.
          end: new Date(
            zonedDateTimeToUtc(addLocalDays(last, 1), '00:00', ctx.timezone).getTime() +
              total * 60_000,
          ),
        },
        ctx.settings.bufferMinutes,
      );
      const google = await loadCalendarBlocks(calendarService, logger, {
        tenantId,
        resources: ctx.resources,
        window,
        timezone: ctx.timezone,
        correlationId,
      });
      const db = await withTenantContext(tenantId, (tx) =>
        loadDbBusy(
          tx,
          tenantId,
          ctx.resources.map((r) => r.id),
          window,
        ),
      );
      const busy = mergeBusy(db, google.busy);
      const resources = ctx.resources.map(toAvailabilityResource);
      const mode = ctx.settings.bookingMode === 'TABLE' ? 'TABLE' : 'HOURLY';
      const nowValue = now();
      const days = dates.map((date) =>
        computeComboAvailability({
          date,
          timezone: ctx.timezone,
          businessHours: ctx.settings.businessHours,
          is24x7: ctx.settings.is24x7,
          bufferMinutes: ctx.settings.bufferMinutes,
          now: nowValue,
          legs: ctx.services.map((svc) => ({
            serviceId: svc.id,
            durationMinutes: svc.durationMinutes,
            serviceCategoryKey: svc.categoryKey,
          })),
          resources,
          busyIntervalsByResource: busy,
          categoryPools: google.pools,
          ...(query.quantity !== undefined && { quantity: query.quantity }),
          ...(mode === 'TABLE' && { partySize: query.partySize ?? 1 }),
        }),
      );
      return {
        mode,
        timezone: ctx.timezone,
        services: ctx.services,
        resourceNames: new Map(ctx.resources.map((r) => [r.id, r.name])),
        days,
      };
    },
  };
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;
