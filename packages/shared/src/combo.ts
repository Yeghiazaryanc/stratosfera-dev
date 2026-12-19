/**
 * Pure sequential combo planner (Phase 2.5 / Module 3): 2–3 services booked
 * back-to-back on the same local day, zero gap and zero overlap between legs,
 * each leg on its own (or a shared) resource. No I/O.
 */
import {
  type AvailabilityResource,
  type BusyInterval,
  type CategoryPool,
  type ClosedReason,
  DEFAULT_MIN_LEAD_MINUTES,
  DEFAULT_SLOT_STEP_MINUTES,
  bookableResources,
  candidateStarts,
  closuresCover,
  freeResourceIds,
  openingWindow,
} from './availability';
import type { BusinessHours } from './business-hours';

export const COMBO_MIN_LEGS = 2;
export const COMBO_MAX_LEGS = 3;

const MINUTE_MS = 60_000;

export interface ComboLegInput {
  serviceId: string;
  durationMinutes: number;
  serviceCategoryKey: string | null;
  /** Customer-requested resource for this leg (must still be free). */
  requestedResourceId?: string;
}

export interface ComboAvailabilityInput {
  /** Local start date (`YYYY-MM-DD`); the whole chain runs on this day. */
  date: string;
  timezone: string;
  businessHours: BusinessHours;
  is24x7?: boolean;
  bufferMinutes: number;
  now: Date;
  /** In the customer's order — never reordered. */
  legs: readonly ComboLegInput[];
  resources: readonly AvailabilityResource[];
  busyIntervalsByResource: ReadonlyMap<string, readonly BusyInterval[]>;
  categoryPools?: readonly CategoryPool[];
  quantity?: number;
  partySize?: number;
  slotStepMinutes?: number;
  minLeadMinutes?: number;
  /** Only evaluate this exact start (booking re-check). */
  onlyStart?: Date;
}

export interface ComboLegSlot {
  serviceId: string;
  startAt: string;
  endAt: string;
  resourceId: string;
}

export interface ComboSlot {
  startAt: string;
  endAt: string;
  legs: ComboLegSlot[];
}

export interface ComboAvailabilityResult {
  date: string;
  closed: boolean;
  closedReason: ClosedReason | null;
  combos: ComboSlot[];
}

/**
 * Leg i starts exactly when leg i-1 ends. Resource choice per leg: the
 * customer's requested resource, else the previous leg's resource when it is
 * eligible and free (fewer hand-offs), else the best fit. The booking buffer
 * applies against other bookings only — never between the combo's own legs,
 * which are planned together before anything is written.
 */
export function computeComboAvailability(input: ComboAvailabilityInput): ComboAvailabilityResult {
  if (input.legs.length < COMBO_MIN_LEGS || input.legs.length > COMBO_MAX_LEGS) {
    throw new RangeError(`A combo needs ${String(COMBO_MIN_LEGS)}–${String(COMBO_MAX_LEGS)} legs`);
  }
  if (input.legs.some((l) => l.durationMinutes <= 0)) {
    throw new RangeError('durationMinutes must be positive');
  }
  const window = openingWindow(input.date, input.timezone, input.businessHours, input.is24x7);
  if (window === null) {
    return { date: input.date, closed: true, closedReason: 'BUSINESS_HOURS', combos: [] };
  }
  const legCandidates = input.legs.map((leg) =>
    bookableResources(input.resources, leg.serviceCategoryKey, input.partySize),
  );
  const busyOf = (id: string) => input.busyIntervalsByResource.get(id) ?? [];
  const everyCandidate = legCandidates.flat();
  if (
    everyCandidate.length > 0 &&
    everyCandidate.every((r) => closuresCover(busyOf(r.id), window))
  ) {
    return { date: input.date, closed: true, closedReason: 'CALENDAR_CLOSURE', combos: [] };
  }
  const total = input.legs.reduce((sum, l) => sum + l.durationMinutes, 0);
  const step = input.slotStepMinutes ?? DEFAULT_SLOT_STEP_MINUTES;
  const earliest =
    input.now.getTime() + (input.minLeadMinutes ?? DEFAULT_MIN_LEAD_MINUTES) * MINUTE_MS;
  const starts =
    input.onlyStart === undefined
      ? candidateStarts(input.date, input.timezone, input.businessHours, input.is24x7, total, step)
      : [input.onlyStart];

  const combos: ComboSlot[] = [];
  for (const start of starts) {
    if (start.getTime() < earliest) continue;
    const chainEnd = start.getTime() + total * MINUTE_MS;
    if (input.is24x7 !== true) {
      // Closing-time boundary: the LAST leg must end by closing.
      if (start.getTime() < window.start.getTime() || chainEnd > window.end.getTime()) continue;
    } else if (
      start.getTime() < window.start.getTime() ||
      start.getTime() >= window.end.getTime()
    ) {
      continue;
    }
    const legs: ComboLegSlot[] = [];
    let cursor = start.getTime();
    let previous: string | undefined;
    for (const [i, leg] of input.legs.entries()) {
      const interval = {
        start: new Date(cursor),
        end: new Date(cursor + leg.durationMinutes * MINUTE_MS),
      };
      const free = freeResourceIds(legCandidates[i] ?? [], {
        interval,
        busyIntervalsByResource: input.busyIntervalsByResource,
        bufferMinutes: input.bufferMinutes,
        ...(input.quantity !== undefined && { quantity: input.quantity }),
        ...(input.categoryPools !== undefined && { categoryPools: input.categoryPools }),
        allResources: input.resources,
      });
      const chosen =
        leg.requestedResourceId !== undefined
          ? free.find((id) => id === leg.requestedResourceId)
          : (free.find((id) => id === previous) ?? free[0]);
      if (chosen === undefined) break;
      legs.push({
        serviceId: leg.serviceId,
        startAt: interval.start.toISOString(),
        endAt: interval.end.toISOString(),
        resourceId: chosen,
      });
      previous = chosen;
      cursor = interval.end.getTime();
    }
    if (legs.length === input.legs.length) {
      combos.push({
        startAt: start.toISOString(),
        endAt: new Date(chainEnd).toISOString(),
        legs,
      });
    }
  }
  return { date: input.date, closed: false, closedReason: null, combos };
}
