'use client';

import type { PaddleClientConfig } from '@stratosfera/shared';
import { z } from 'zod';

/** Minimal surface of Paddle.js v2 used here (loaded on demand, only in `paddle` mode). */
interface PaddleJs {
  Environment: { set(environment: 'sandbox'): void };
  Initialize(options: { token: string; eventCallback: (event: unknown) => void }): void;
  Checkout: {
    open(options: { transactionId: string; customer: { email: string } }): void;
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
  constructor(message = 'Paddle.js could not be loaded') {
    super(message);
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
 * Opens the Paddle overlay for the transaction the server created. Never open it
 * from a price id: each overlay would then be a separate purchase. Resolves
 * `true` once Paddle reports `checkout.completed`, `false` when the overlay is
 * closed without paying; rejects when it fails before it has loaded.
 */
export async function openPaddleCheckout(
  config: PaddleClientConfig,
  checkout: { transactionId: string; customerEmail: string },
): Promise<boolean> {
  const paddle = await loadPaddle(config);
  return new Promise<boolean>((resolve, reject) => {
    let loaded = false;
    let completed = false;
    const listener: CheckoutListener = (name) => {
      if (name === 'checkout.loaded') loaded = true;
      if (name === 'checkout.completed') completed = true;
      if (name === 'checkout.closed') {
        listeners.delete(listener);
        resolve(completed);
      }
      // Later errors (e.g. a declined card) are shown inside the overlay.
      if (name === 'checkout.error' && !loaded) {
        listeners.delete(listener);
        reject(new PaddleJsError('The checkout could not be opened'));
      }
    };
    listeners.add(listener);
    paddle.Checkout.open({
      transactionId: checkout.transactionId,
      customer: { email: checkout.customerEmail },
    });
  });
}
