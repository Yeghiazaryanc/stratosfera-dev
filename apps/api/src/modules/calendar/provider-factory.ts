import type { RuntimeEnv } from '../../config/env';
import type { Logger } from '../../lib/logger';
import type { CalendarProvider } from './calendar-provider';
import { GoogleCalendarProvider } from './google-provider';
import { MockCalendarProvider } from './mock-provider';

/**
 * CALENDAR_PROVIDER=mock → mock; CALENDAR_PROVIDER=google → Google (credentials
 * required by the env schema); unset → Google when client id + secret +
 * redirect URI are present, otherwise the deterministic mock.
 */
export function createCalendarProvider(env: RuntimeEnv, logger: Logger): CalendarProvider {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = env;
  const redirectUri = env.GOOGLE_REDIRECT_URI;
  const wantsGoogle =
    env.CALENDAR_PROVIDER === 'google' ||
    (env.CALENDAR_PROVIDER === undefined && clientId !== undefined && clientSecret !== undefined);
  if (wantsGoogle) {
    if (clientId === undefined || clientSecret === undefined || redirectUri === undefined) {
      throw new Error(
        'Google Calendar requires GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI',
      );
    }
    logger.info({ provider: 'google' }, 'calendar provider selected');
    return new GoogleCalendarProvider({ clientId, clientSecret, redirectUri });
  }
  logger.info(
    { provider: 'mock' },
    'calendar provider selected (no Google credentials or CALENDAR_PROVIDER=mock)',
  );
  return new MockCalendarProvider();
}
