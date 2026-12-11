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
