import { timingSafeEqual } from 'node:crypto';
import {
  type ConnectUrlResponse,
  MANAGER_ROLES,
  OAuthCallbackQuerySchema,
  SelectCalendarRequestSchema,
} from '@stratosfera/shared';
import { type Request, type RequestHandler, type Response, Router } from 'express';
import { z } from 'zod';
import { readCookie } from '../../lib/cookies';
import type { Logger } from '../../lib/logger';
import { requireRole } from '../../middleware/auth';
import { getAuth } from '../auth/auth-context';
import { generateOpaqueToken, sha256Hex } from '../auth/tokens';
import type { CalendarConnectionService } from './calendar-connection.service';
import type { CalendarProvider, ProviderCalendar } from './calendar-provider';
import {
  OAUTH_STATE_TTL_SECONDS,
  type OAuthStatePayload,
  type OAuthStateSigner,
  type OAuthStateStore,
} from './oauth-state';

/** Ties an OAuth state to the browser that requested it. */
export const OAUTH_BROWSER_COOKIE = 'stratosfera_gcal_oauth';
/** Covers both `/connect-url` (sets or reuses it) and `/callback` (checks it). */
const OAUTH_BROWSER_COOKIE_PATH = '/api/v1/integrations/google';
/** `generateOpaqueToken()`: 32 random bytes, base64url. */
const BrowserTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export interface CalendarRouterDeps {
  authenticate: RequestHandler;
  provider: CalendarProvider;
  connectionService: CalendarConnectionService;
  stateSigner: OAuthStateSigner;
  stateStore: OAuthStateStore;
  /** `Secure` cookie flag — true in production. */
  secureCookies: boolean;
  webOrigin: string;
  logger: Logger;
  /** Post-reconnect resync of bookings that never reached Google (best-effort). */
  onReconnected?: (tenantId: string, correlationId: string) => Promise<void>;
}

/** `/api/v1/integrations/google` — Google Calendar OAuth + calendar selection. */
export function createCalendarRouter(deps: CalendarRouterDeps): Router {
  const { authenticate, provider, connectionService, stateSigner, stateStore, logger } = deps;
  const router = Router();
  const managersOnly = requireRole(...MANAGER_ROLES);
  const bookingsUrl = (result: 'connected' | 'error') =>
    `${deps.webOrigin.replace(/\/+$/, '')}/bookings?calendar=${result}`;

  function failRedirect(res: Response, reason: string, correlationId: string): void {
    logger.warn({ reason, correlationId }, 'google calendar oauth callback rejected');
    res.redirect(302, bookingsUrl('error'));
  }

  /** The cookie value of this browser, if it holds a well-formed one. */
  function browserToken(req: Request): string | null {
    return BrowserTokenSchema.safeParse(readCookie(req, OAUTH_BROWSER_COOKIE)).data ?? null;
  }

  function isSameBrowser(req: Request, binding: OAuthStatePayload): boolean {
    const token = browserToken(req);
    if (token === null || binding.browserHash === undefined) return false;
    return timingSafeEqual(
      Buffer.from(sha256Hex(token), 'hex'),
      Buffer.from(binding.browserHash, 'hex'),
    );
  }

  /**
   * Browser redirect target. Authenticated by the signed, single-use state
   * (bound to tenant + user in Redis) plus the cookie of the browser that
   * started the flow. Without the cookie check, a victim who opens an attacker's
   * consent link would connect their calendar to the attacker's workspace.
   */
  router.get('/callback', async (req, res) => {
    const parsed = OAuthCallbackQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      failRedirect(res, 'invalid_query', req.correlationId);
      return;
    }
    const nonce = stateSigner.verify(parsed.data.state);
    if (nonce === null) {
      failRedirect(res, 'bad_signature', req.correlationId);
      return;
    }
    // GETDEL: consumed before anything else, so a replay can never succeed.
    const binding = await stateStore.consume(nonce);
    if (binding === null) {
      failRedirect(res, 'state_missing_or_used', req.correlationId);
      return;
    }
    // The cookie is kept: a second tab may still be finishing its own flow.
    if (!isSameBrowser(req, binding)) {
      failRedirect(res, 'browser_mismatch', req.correlationId);
      return;
    }
    if (parsed.data.error !== undefined || parsed.data.code === undefined) {
      failRedirect(res, 'consent_denied', req.correlationId);
      return;
    }

    // External HTTP strictly outside any DB transaction.
    const tokens = await provider.exchangeCode(parsed.data.code).catch((err: unknown) => {
      logger.warn({ err, correlationId: req.correlationId }, 'google code exchange failed');
      return null;
    });
    if (tokens === null) {
      failRedirect(res, 'exchange_failed', req.correlationId);
      return;
    }
    let calendars: ProviderCalendar[] | null = null;
    try {
      calendars = await provider.listCalendars(tokens.accessToken);
    } catch (err: unknown) {
      // Non-fatal: the connection works without the count; it is refreshed later.
      logger.warn({ err, correlationId: req.correlationId }, 'google calendar list failed');
    }
    await connectionService.saveConnection(binding, tokens, calendars, req.correlationId);
    if (deps.onReconnected !== undefined) {
      try {
        await deps.onReconnected(binding.tenantId, req.correlationId);
      } catch (err: unknown) {
        // The connection is saved; bookings stay PENDING_SYNC and retry on their next change.
        logger.warn(
          {
            tenantId: binding.tenantId,
            correlationId: req.correlationId,
            errName: err instanceof Error ? err.name : 'unknown',
          },
          'calendar resync after reconnect failed',
        );
      }
    }
    res.redirect(302, bookingsUrl('connected'));
  });

  router.use(authenticate);

  router.get('/status', async (req, res) => {
    const { tenantId } = getAuth(req);
    res.json(await connectionService.getStatus(tenantId));
  });

  router.post('/connect-url', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { nonce, state } = stateSigner.create();
    // Reused across tabs so that starting a second flow does not break the first.
    const token = browserToken(req) ?? generateOpaqueToken();
    const saved = await stateStore.save(
      nonce,
      { tenantId: auth.tenantId, userId: auth.userId, browserHash: sha256Hex(token) },
      OAUTH_STATE_TTL_SECONDS,
    );
    if (!saved) throw new Error('OAuth nonce collision');
    // `lax`: sent on Google's top-level redirect back. Always re-sent, so a
    // reused value lives as long as the state it protects.
    res.cookie(OAUTH_BROWSER_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: deps.secureCookies,
      path: OAUTH_BROWSER_COOKIE_PATH,
      maxAge: OAUTH_STATE_TTL_SECONDS * 1000,
    });
    const body: ConnectUrlResponse = { url: provider.buildAuthorizationUrl(state) };
    res.json(body);
  });

  router.get('/calendars', managersOnly, async (req, res) => {
    const { tenantId } = getAuth(req);
    res.json(await connectionService.listCalendars(tenantId));
  });

  router.patch('/calendar', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    const { calendarId } = SelectCalendarRequestSchema.parse(req.body);
    await connectionService.selectCalendar(auth, calendarId, req.correlationId);
    res.json(await connectionService.getStatus(auth.tenantId));
  });

  router.delete('/', managersOnly, async (req, res) => {
    const auth = getAuth(req);
    await connectionService.disconnect(auth, req.correlationId);
    res.json(await connectionService.getStatus(auth.tenantId));
  });

  return router;
}
