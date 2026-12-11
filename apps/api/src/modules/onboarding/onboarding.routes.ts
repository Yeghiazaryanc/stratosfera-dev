import { AppError, OnboardingAudioParamsSchema } from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import { getAuth } from '../auth/auth-context';
import { MediaProviderError } from '../ai/media-provider';
import type { OnboardingService } from './onboarding.service';

export function createOnboardingRouter(deps: {
  authenticate: RequestHandler;
  onboardingService: OnboardingService;
}): Router {
  const { onboardingService } = deps;
  const router = Router();
  router.use(deps.authenticate);

  router.get('/status', async (req, res) => {
    res.json(await onboardingService.status(getAuth(req).userId));
  });

  router.post('/complete', async (req, res) => {
    res.json(await onboardingService.complete(getAuth(req), req.correlationId));
  });

  router.get('/audio/:locale/:step', async (req, res) => {
    const parsed = OnboardingAudioParamsSchema.safeParse(req.params);
    if (!parsed.success) throw new AppError('NOT_FOUND', 'Narration not found');
    let audio: Awaited<ReturnType<OnboardingService['audio']>>;
    try {
      audio = await onboardingService.audio(parsed.data.locale, parsed.data.step);
    } catch (err: unknown) {
      if (err instanceof MediaProviderError) {
        throw new AppError('AI_PROVIDER_ERROR', 'Voice narration is unavailable right now', {
          cause: err,
        });
      }
      throw err;
    }
    res
      .status(200)
      .set({
        'Content-Type': audio.mimeType,
        'Content-Length': String(audio.body.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=86400',
        'X-Audio-Cache': audio.cache,
      })
      .end(audio.body);
  });

  return router;
}
