import { prisma, withTenantContext } from '@stratosfera/db';
import {
  AppError,
  ONBOARDING_SCRIPTS,
  ONBOARDING_SCRIPT_VERSION,
  type OnboardingLocale,
  type OnboardingStatus,
} from '@stratosfera/shared';
import type { Logger } from '../../lib/logger';
import { ObjectNotFoundError, type ObjectStorage } from '../../lib/storage/object-storage';
import { MEDIA_TIMEOUT_MS, type MediaProvider } from '../ai/media-provider';
import type { AuthContext } from '../auth/auth-context';
import { writeAudit } from '../shared/audit';

/** TTS output is far below this; guards against a corrupted cache object. */
const AUDIO_READ_MAX_BYTES = 8 * 1024 * 1024;
/** OpenAI voice used for the concierge narration. */
const CONCIERGE_VOICE = 'coral';

export type OnboardingStepKey = '1' | '2' | '3' | '4';

/**
 * Global (not tenant) cache key, namespaced by provider mode so a mock WAV
 * can never be served once `MEDIA_PROVIDER=openai` (and vice versa).
 */
export function onboardingAudioKey(
  mode: MediaProvider['mode'],
  locale: OnboardingLocale,
  step: OnboardingStepKey,
): string {
  return `system/onboarding/${ONBOARDING_SCRIPT_VERSION}/${mode}/${locale}-step-${step}.audio`;
}

export interface OnboardingAudio {
  body: Buffer;
  mimeType: string;
  cache: 'HIT' | 'MISS';
}

export interface OnboardingServiceDeps {
  storage: ObjectStorage;
  mediaProvider: MediaProvider;
  logger: Logger;
  now: () => Date;
}

export function createOnboardingService(deps: OnboardingServiceDeps) {
  const { storage, mediaProvider, logger, now } = deps;
  /** In-process single-flight: concurrent cache misses synthesize once. */
  const inFlight = new Map<string, Promise<{ body: Buffer; mimeType: string }>>();

  async function readCached(key: string): Promise<{ body: Buffer; mimeType: string } | null> {
    const head = await storage.headObject(key);
    const mimeType = head?.contentType ?? null;
    if (mimeType === null) return null;
    try {
      return {
        body: await storage.getObjectBuffer(key, AUDIO_READ_MAX_BYTES),
        mimeType,
      };
    } catch (err: unknown) {
      if (err instanceof ObjectNotFoundError) return null;
      throw err;
    }
  }

  async function synthesizeAndStore(
    key: string,
    locale: OnboardingLocale,
    step: OnboardingStepKey,
  ): Promise<{ body: Buffer; mimeType: string }> {
    const speech = await mediaProvider.synthesizeSpeech(
      {
        text: ONBOARDING_SCRIPTS[locale][step].narration,
        voice: CONCIERGE_VOICE,
        language: locale,
      },
      AbortSignal.timeout(MEDIA_TIMEOUT_MS),
    );
    await storage.putObject({ key, contentType: speech.mimeType, body: speech.audioBuffer });
    logger.info({ locale, step, provider: mediaProvider.mode }, 'onboarding narration cached');
    return { body: speech.audioBuffer, mimeType: speech.mimeType };
  }

  async function status(userId: string): Promise<OnboardingStatus> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { onboardingCompletedAt: true },
    });
    if (user === null) throw new AppError('UNAUTHENTICATED', 'Session is no longer valid');
    return {
      completed: user.onboardingCompletedAt !== null,
      completedAt: user.onboardingCompletedAt?.toISOString() ?? null,
    };
  }

  return {
    status,

    /** Idempotent: the first completion timestamp is kept. */
    async complete(auth: AuthContext, correlationId: string): Promise<OnboardingStatus> {
      const completedAt = now();
      const { count } = await prisma.user.updateMany({
        where: { id: auth.userId, onboardingCompletedAt: null },
        data: { onboardingCompletedAt: completedAt },
      });
      if (count > 0) {
        await withTenantContext(auth.tenantId, (tx) =>
          writeAudit(tx, {
            tenantId: auth.tenantId,
            actorUserId: auth.userId,
            action: 'onboarding.completed',
            resourceType: 'user',
            resourceId: auth.userId,
            correlationId,
          }),
        );
      }
      return status(auth.userId);
    },

    async audio(locale: OnboardingLocale, step: OnboardingStepKey): Promise<OnboardingAudio> {
      const key = onboardingAudioKey(mediaProvider.mode, locale, step);
      const cached = await readCached(key);
      if (cached !== null) return { ...cached, cache: 'HIT' };

      let pending = inFlight.get(key);
      if (pending === undefined) {
        pending = synthesizeAndStore(key, locale, step).finally(() => {
          inFlight.delete(key);
        });
        inFlight.set(key, pending);
      }
      return { ...(await pending), cache: 'MISS' };
    },
  };
}

export type OnboardingService = ReturnType<typeof createOnboardingService>;
