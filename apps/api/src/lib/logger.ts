import { pino, type DestinationStream, type Logger, type LevelWithSilent } from 'pino';
import { serializeError } from './error-serializer';

/** Paths censored in every log line (PII & secrets). */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-stratosfera-client-ip"]',
  'res.headers["set-cookie"]',
  'req.body.password',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.tokenHash',
  '*.apiKey',
  '*.accessToken',
  '*.refreshToken',
  '*.accessTokenEncrypted',
  '*.refreshTokenEncrypted',
  '*.access_token',
  '*.refresh_token',
  '*.encryptedCredentials',
  '*.clientSecret',
  '*.client_secret',
  'req.query.code',
  'req.query.state',
  '*.phone',
  '*.email',
  '*.customerPhone',
  '*.customerEmail',
  '*.secret',
  '*.bookingWebhookSecret',
  '*.bookingWebhookSecretEnc',
  'req.body.bookingWebhookSecret',
] as const;

export interface LoggerOptions {
  level: LevelWithSilent;
  service?: string;
  /** Defaults to stdout. Injectable for tests. */
  destination?: DestinationStream;
}

export function createLogger({
  level,
  service = 'stratosfera-api',
  destination,
}: LoggerOptions): Logger {
  const options = {
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
    serializers: { err: (err: unknown) => serializeError(err) },
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}

export type { Logger };
