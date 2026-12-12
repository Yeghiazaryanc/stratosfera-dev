'use client';

import type { EmbeddedSignupConfig } from '@stratosfera/shared';
import { z } from 'zod';

/** Minimal surface of the Facebook JS SDK used here (loaded on demand only). */
interface FacebookSdk {
  init(params: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(
    callback: (response: unknown) => void,
    options: {
      config_id?: string;
      scope?: string;
      response_type: 'code';
      override_default_response_type: true;
      extras?: Record<string, unknown>;
    },
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';
const SDK_TIMEOUT_MS = 15_000;

const LoginResponseSchema = z.object({
  authResponse: z
    .object({ code: z.string().min(1) })
    .nullable()
    .optional(),
});

/** `WA_EMBEDDED_SIGNUP` session info posted by Meta's popup. */
const SessionMessageSchema = z.object({
  type: z.literal('WA_EMBEDDED_SIGNUP'),
  event: z.string(),
  data: z
    .object({
      phone_number_id: z.string().optional(),
      waba_id: z.string().optional(),
    })
    .partial()
    .optional(),
});

export class FacebookSdkError extends Error {
  constructor(readonly reason: 'load_failed' | 'cancelled') {
    super(reason === 'cancelled' ? 'Sign-up was cancelled' : 'Facebook SDK could not be loaded');
    this.name = 'FacebookSdkError';
  }
}

let sdkPromise: Promise<FacebookSdk> | null = null;

function loadSdk(config: EmbeddedSignupConfig): Promise<FacebookSdk> {
  sdkPromise ??= new Promise<FacebookSdk>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FacebookSdkError('load_failed'));
    }, SDK_TIMEOUT_MS);
    window.fbAsyncInit = () => {
      clearTimeout(timer);
      const fb = window.FB;
      if (fb === undefined) {
        reject(new FacebookSdkError('load_failed'));
        return;
      }
      fb.init({
        appId: config.appId,
        autoLogAppEvents: true,
        xfbml: false,
        version: config.graphApiVersion,
      });
      resolve(fb);
    };
    const script = document.createElement('script');
    script.src = SDK_SRC;
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => {
      clearTimeout(timer);
      reject(new FacebookSdkError('load_failed'));
    };
    document.body.appendChild(script);
  }).catch((err: unknown) => {
    // Allow a later retry (e.g. after the user disables a blocker).
    sdkPromise = null;
    throw err;
  });
  return sdkPromise;
}

function parseSessionMessage(event: MessageEvent<unknown>) {
  if (!event.origin.endsWith('facebook.com') || typeof event.data !== 'string') return null;
  let json: unknown;
  try {
    json = JSON.parse(event.data);
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = SessionMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/**
 * WhatsApp Embedded Signup (Coexistence-ready). Resolves with the one-time
 * `code` plus the WABA / phone number ids the popup posts back; the code is
 * exchanged for a token server-side only.
 */
export async function launchWhatsAppSignup(
  config: EmbeddedSignupConfig,
  coexistence: boolean,
): Promise<{ code: string; wabaId?: string; phoneNumberId?: string }> {
  const fb = await loadSdk(config);
  let wabaId: string | undefined;
  let phoneNumberId: string | undefined;
  const onMessage = (event: MessageEvent<unknown>) => {
    const message = parseSessionMessage(event);
    if (message === null) return;
    if (message.data?.waba_id !== undefined) wabaId = message.data.waba_id;
    if (message.data?.phone_number_id !== undefined) phoneNumberId = message.data.phone_number_id;
  };
  window.addEventListener('message', onMessage);
  try {
    const code = await new Promise<string>((resolve, reject) => {
      fb.login(
        (response) => {
          const parsed = LoginResponseSchema.safeParse(response);
          const value = parsed.success ? parsed.data.authResponse?.code : undefined;
          if (value === undefined) reject(new FacebookSdkError('cancelled'));
          else resolve(value);
        },
        {
          config_id: config.configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: coexistence
            ? {
                setup: {},
                featureType: 'whatsapp_business_app_onboarding',
                sessionInfoVersion: '3',
              }
            : { setup: {}, sessionInfoVersion: '3' },
        },
      );
    });
    return {
      code,
      ...(wabaId !== undefined && { wabaId }),
      ...(phoneNumberId !== undefined && { phoneNumberId }),
    };
  } finally {
    window.removeEventListener('message', onMessage);
  }
}

/** Facebook Login for Instagram messaging (Page-linked professional account). */
export async function launchInstagramLogin(config: EmbeddedSignupConfig): Promise<string> {
  const fb = await loadSdk(config);
  return new Promise<string>((resolve, reject) => {
    fb.login(
      (response) => {
        const parsed = LoginResponseSchema.safeParse(response);
        const value = parsed.success ? parsed.data.authResponse?.code : undefined;
        if (value === undefined) reject(new FacebookSdkError('cancelled'));
        else resolve(value);
      },
      {
        scope:
          'instagram_basic,instagram_manage_messages,pages_show_list,pages_manage_metadata,pages_messaging,business_management',
        response_type: 'code',
        override_default_response_type: true,
      },
    );
  });
}
