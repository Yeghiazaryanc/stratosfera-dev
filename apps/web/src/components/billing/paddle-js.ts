'use client';

import type { PaddleClientConfig, PaddleTenantLink } from '@stratosfera/shared';
import { z } from 'zod';

/** Minimal surface of Paddle.js v2 used here (loaded on demand, only in `paddle` mode). */
interface PaddleJs {
  Environment: { set(environment: 'sandbox'): void };
  Initialize(options: { token: string; eventCallback: (event: unknown) => void }): void;
  Checkout: {
    open(options: {
      items: { priceId: string; quantity: number }[];
      customer: { email: string };
      customData: PaddleTenantLink;
    }): void;
  };
}

declare global {
  interface Window {
    Paddle?: PaddleJs;
  }
}

const PADDLE_JS_SRC = 'https://cdn.paddle.com/paddle/v2/paddle.js';

const PaddleEventSchema = z.object({ name: z.string() });

export class PaddleJsError extends Error {
  constructor() {
    super('Paddle.js could not be loaded');
    this.name = 'PaddleJsError';
  }
}

type CheckoutListener = (eventName: string) => void;
const listeners = new Set<CheckoutListener>();
let paddlePromise: Promise<PaddleJs> | null = null;

function loadPaddle(config: PaddleClientConfig): Promise<PaddleJs> {
  paddlePromise ??= new Promise<PaddleJs>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PADDLE_JS_SRC;
    script.async = true;
    script.onload = () => {
      const paddle = window.Paddle;
      if (paddle === undefined) {
        reject(new PaddleJsError());
        return;
      }
      if (config.environment === 'sandbox') paddle.Environment.set('sandbox');
      paddle.Initialize({
        token: config.clientToken,
        eventCallback: (event) => {
          const parsed = PaddleEventSchema.safeParse(event);
          if (!parsed.success) return;
          for (const listener of listeners) listener(parsed.data.name);
        },
      });
      resolve(paddle);
    };
    script.onerror = () => {
      reject(new PaddleJsError());
    };
    document.body.appendChild(script);
  }).catch((err: unknown) => {
    // Allow a retry later (e.g. after disabling a content blocker).
    paddlePromise = null;
    throw err;
  });
  return paddlePromise;
}

/**
 * Opens the Paddle overlay checkout with server-built parameters (the signed
 * tenant link travels in `customData`). Resolves `true` once Paddle reports
 * `checkout.completed`, `false` when the overlay is closed without paying.
 */
export async function openPaddleCheckout(
  config: PaddleClientConfig,
  checkout: { priceId: string; customerEmail: string; customData: PaddleTenantLink },
): Promise<boolean> {
  const paddle = await loadPaddle(config);
  return new Promise<boolean>((resolve) => {
    let completed = false;
    const listener: CheckoutListener = (name) => {
      if (name === 'checkout.completed') completed = true;
      if (name === 'checkout.closed') {
        listeners.delete(listener);
        resolve(completed);
      }
    };
    listeners.add(listener);
    paddle.Checkout.open({
      items: [{ priceId: checkout.priceId, quantity: 1 }],
      customer: { email: checkout.customerEmail },
      customData: checkout.customData,
    });
  });
}
