import { cookies } from 'next/headers';
import { type ActiveLocale, LOCALE_COOKIE_NAME, parseLocale } from './config';

/** Locale for the current request, from the `stratosfera-locale` cookie. */
export async function getServerLocale(): Promise<ActiveLocale> {
  const store = await cookies();
  return parseLocale(store.get(LOCALE_COOKIE_NAME)?.value);
}
