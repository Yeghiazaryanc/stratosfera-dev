import type { BillingMode, PaddleClientConfig } from '@stratosfera/shared';
import { type RuntimeEnv, resolveBillingMode } from '../../config/env';
import type { Logger } from '../../lib/logger';
import { type BillingProvider, MOCK_PRICE_IDS, type PlanPriceMap } from './billing-provider';
import { PaddleBillingProvider } from './paddle-billing-provider';
import { resolvePaddleWebhookSecret } from './paddle-signature';

/** Everything `createApp` needs to wire billing (provider built per mode). */
export interface BillingRuntime {
  mode: BillingMode;
  /** HMAC secret for `Paddle-Signature` (HKDF-derived in mock mode). */
  webhookSecret: string;
  prices: PlanPriceMap;
  paddleClientConfig: PaddleClientConfig | null;
  /** Paddle REST client in `paddle` mode; `null` → the app builds the mock provider. */
  paddleProvider: BillingProvider | null;
}

export function createBillingRuntime(env: RuntimeEnv, logger: Logger): BillingRuntime {
  const mode = resolveBillingMode(env);
  const webhookSecret = resolvePaddleWebhookSecret(env);
  if (mode === 'mock') {
    logger.info({ provider: 'mock' }, 'billing provider selected (mock, instant plan switching)');
    return {
      mode,
      webhookSecret,
      prices: MOCK_PRICE_IDS,
      paddleClientConfig: null,
      paddleProvider: null,
    };
  }
  const {
    PADDLE_API_KEY,
    PADDLE_CLIENT_TOKEN,
    PADDLE_PRICE_STARTER,
    PADDLE_PRICE_PRO,
    PADDLE_PRICE_BUSINESS_VIP,
  } = env;
  if (
    PADDLE_API_KEY === undefined ||
    PADDLE_CLIENT_TOKEN === undefined ||
    PADDLE_PRICE_STARTER === undefined ||
    PADDLE_PRICE_PRO === undefined ||
    PADDLE_PRICE_BUSINESS_VIP === undefined
  ) {
    // Unreachable: the env schema requires all of them in paddle mode.
    throw new Error('BILLING_PROVIDER=paddle requires PADDLE_* configuration');
  }
  const prices: PlanPriceMap = {
    STARTER: PADDLE_PRICE_STARTER,
    PRO: PADDLE_PRICE_PRO,
    BUSINESS_VIP: PADDLE_PRICE_BUSINESS_VIP,
  };
  logger.info({ provider: 'paddle', environment: env.PADDLE_ENV }, 'billing provider selected');
  return {
    mode,
    webhookSecret,
    prices,
    paddleClientConfig: {
      environment: env.PADDLE_ENV,
      clientToken: PADDLE_CLIENT_TOKEN,
      priceIds: prices,
    },
    paddleProvider: new PaddleBillingProvider({
      apiKey: PADDLE_API_KEY,
      environment: env.PADDLE_ENV,
      logger,
    }),
  };
}
