import { AppError, type MultiDayRejection } from '@stratosfera/shared';

const MULTI_DAY_MESSAGES: Readonly<Record<MultiDayRejection, { field: string; message: string }>> =
  {
    INVALID_DATES: { field: 'checkInDate', message: 'Use real calendar dates (YYYY-MM-DD)' },
    CHECKOUT_NOT_AFTER_CHECKIN: {
      field: 'checkOutDate',
      message: 'Check-out must be after check-in',
    },
    STAY_TOO_LONG: { field: 'checkOutDate', message: 'Stays are limited to 60 nights' },
    CHECKIN_IN_PAST: { field: 'checkInDate', message: 'Check-in date is in the past' },
  };

export function multiDayRejection(reason: MultiDayRejection): AppError {
  const { field, message } = MULTI_DAY_MESSAGES[reason];
  return new AppError('VALIDATION_ERROR', message, { fieldErrors: { [field]: [message] } });
}

export function slotUnavailable(message = 'This time is no longer available'): AppError {
  return new AppError('SLOT_UNAVAILABLE', message);
}

/** The overlapping active booking the same customer already holds. */
export interface DuplicateBookingSummary {
  id: string;
  serviceName: string | null;
  resourceName: string;
  startAt: Date;
  endAt: Date;
}

/**
 * AI guard: the chat customer already has an active (PENDING / CONFIRMED)
 * booking overlapping the requested interval. Carries that booking so the
 * assistant can remind the customer instead of creating a duplicate.
 */
export class DuplicateBookingError extends AppError {
  readonly existing: DuplicateBookingSummary;

  constructor(existing: DuplicateBookingSummary) {
    super('DUPLICATE_BOOKING', 'You already have a booking at this time');
    this.name = 'DuplicateBookingError';
    this.existing = existing;
  }
}

/** AI tools cannot move a single leg of a sequential combo (zero-gap chain). */
export class ComboRescheduleError extends AppError {
  constructor() {
    super(
      'CONFLICT',
      'This booking is part of a combo; cancel the combo and book it again to change the time',
    );
    this.name = 'ComboRescheduleError';
  }
}
