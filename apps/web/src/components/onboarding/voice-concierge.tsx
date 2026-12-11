'use client';

import {
  ONBOARDING_SCRIPTS,
  ONBOARDING_STEPS,
  ONBOARDING_TOUR_TARGETS,
  type OnboardingStep,
} from '@stratosfera/shared';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SparklesIcon,
  Volume2Icon,
  VolumeXIcon,
} from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { onboardingAudioUrl } from '@/hooks/use-onboarding';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

const TOTAL = ONBOARDING_STEPS.length;
const SPOTLIGHT_PADDING = 8;

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function stepKey(step: OnboardingStep): '1' | '2' | '3' | '4' {
  switch (step) {
    case 1:
      return '1';
    case 2:
      return '2';
    case 3:
      return '3';
    case 4:
      return '4';
  }
}

function targetSelector(step: OnboardingStep): string {
  return `[data-tour="${ONBOARDING_TOUR_TARGETS[step - 1] ?? ''}"]`;
}

/**
 * Tracks the viewport rect of the current step's `[data-tour]` target (null
 * when it is not on the page: the card is then centered without a cutout).
 * DOM subscription only — resize, scroll and element size changes.
 */
function useTargetRect(step: OnboardingStep): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useEffect(() => {
    const el = document.querySelector(targetSelector(step));
    if (el === null) {
      setRect(null);
      return;
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [step]);
  return rect;
}

/** Errors `play()` raises by design: a newer `src` interrupted it, or no user gesture. */
function isExpectedPlayError(err: unknown): boolean {
  return (
    err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotAllowedError')
  );
}

/**
 * 4-step AI voice onboarding concierge: spotlight on the dashboard targets,
 * narrated (cached TTS) with the same script shown as captions. Audio only
 * ever starts from a click (Play / Next / Back / Replay) — autoplay-safe.
 */
export function VoiceConcierge({
  onFinish,
}: {
  /** Finish or skip (both mark the tour complete). */
  onFinish: () => void;
}) {
  const { t, locale } = useI18n();
  const [step, setStep] = useState<OnboardingStep>(1);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [voiceError, setVoiceError] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  /** Bumped per playback request so late play() rejections of old steps are ignored. */
  const playTokenRef = useRef(0);
  const rect = useTargetRect(step);

  // Device cleanup only: a detached <audio> keeps playing unless paused.
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
    };
  }, []);
  const script = ONBOARDING_SCRIPTS[locale][stepKey(step)];
  const isLast = step === TOTAL;

  const stopAudio = () => {
    playTokenRef.current += 1;
    const audio = audioRef.current;
    if (audio === null) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    setPlaying(false);
  };

  const playStep = (target: OnboardingStep) => {
    const audio = audioRef.current;
    if (audio === null) return;
    playTokenRef.current += 1;
    const token = playTokenRef.current;
    audio.pause();
    audio.src = onboardingAudioUrl(locale, target);
    audio.currentTime = 0;
    audio.muted = muted;
    setVoiceError(false);
    audio.play().catch((err: unknown) => {
      if (token !== playTokenRef.current) return;
      setPlaying(false);
      if (!isExpectedPlayError(err)) setVoiceError(true);
    });
  };

  const goTo = (target: OnboardingStep) => {
    setStep(target);
    playStep(target);
  };

  const finish = () => {
    stopAudio();
    onFinish();
  };

  const togglePlay = () => {
    const audio = audioRef.current;
    if (audio === null) return;
    if (playing) {
      audio.pause();
      return;
    }
    if (audio.getAttribute('src') === null || audio.ended) playStep(step);
    else {
      const token = playTokenRef.current;
      audio.play().catch((err: unknown) => {
        if (token !== playTokenRef.current) return;
        if (!isExpectedPlayError(err)) setVoiceError(true);
      });
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current !== null) audioRef.current.muted = next;
  };

  const spotlight =
    rect === null
      ? null
      : {
          top: rect.top - SPOTLIGHT_PADDING,
          left: rect.left - SPOTLIGHT_PADDING,
          width: rect.width + SPOTLIGHT_PADDING * 2,
          height: rect.height + SPOTLIGHT_PADDING * 2,
        };

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <DialogPrimitive.Portal>
        {spotlight === null ? (
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay" />
        ) : (
          <>
            {/* Transparent overlay keeps the page inert; the cutout is visual only. */}
            <DialogPrimitive.Overlay className="fixed inset-0 z-50" />
            <div
              aria-hidden="true"
              className="pointer-events-none fixed z-50 rounded-xl ring-2 ring-primary transition-all duration-300 motion-reduce:transition-none"
              style={{
                top: spotlight.top,
                left: spotlight.left,
                width: spotlight.width,
                height: spotlight.height,
                boxShadow: '0 0 0 9999px rgb(0 0 0 / 0.55)',
              }}
            />
          </>
        )}
        <DialogPrimitive.Content
          aria-describedby="concierge-caption"
          onInteractOutside={(e) => {
            e.preventDefault();
          }}
          className={cn(
            'fixed z-50 grid max-h-[85dvh] min-w-0 gap-4 overflow-y-auto border bg-card p-4 text-card-foreground shadow-lg outline-none',
            'inset-x-0 bottom-0 rounded-t-2xl pb-[max(1rem,env(safe-area-inset-bottom))]',
            spotlight === null
              ? 'md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-[28rem] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl'
              : 'md:inset-x-auto md:right-6 md:bottom-6 md:w-[26rem] md:rounded-2xl',
          )}
        >
          <div className="flex min-w-0 items-start gap-3">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
              aria-hidden="true"
            >
              <SparklesIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {fmt(t.onboarding.stepOf, { n: step, total: TOTAL })}
              </p>
              <DialogPrimitive.Title className="text-base font-semibold break-words">
                {script.title}
              </DialogPrimitive.Title>
            </div>
          </div>

          <p
            id="concierge-caption"
            className="min-w-0 text-sm leading-relaxed break-words text-subtle-foreground"
          >
            {script.narration}
          </p>

          <div
            className="flex gap-1.5"
            role="progressbar"
            aria-label={t.onboarding.dialogLabel}
            aria-valuemin={1}
            aria-valuemax={TOTAL}
            aria-valuenow={step}
          >
            {ONBOARDING_STEPS.map((s) => (
              <span
                key={s}
                className={cn('h-1 flex-1 rounded-full', s <= step ? 'bg-primary' : 'bg-muted')}
              />
            ))}
          </div>

          {voiceError && (
            <p className="text-xs text-muted-foreground" role="status">
              {t.onboarding.voiceUnavailable}
            </p>
          )}

          <audio
            ref={audioRef}
            preload="none"
            className="hidden"
            onPlay={() => {
              setPlaying(true);
            }}
            onPause={() => {
              setPlaying(false);
            }}
            onEnded={() => {
              setPlaying(false);
            }}
            onError={() => {
              if (audioRef.current?.getAttribute('src') !== null) {
                setPlaying(false);
                setVoiceError(true);
              }
            }}
          />

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={togglePlay}
                aria-label={playing ? t.onboarding.pause : t.onboarding.play}
                title={playing ? t.onboarding.pause : t.onboarding.play}
              >
                {playing ? <PauseIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleMute}
                aria-pressed={muted}
                aria-label={muted ? t.onboarding.unmute : t.onboarding.mute}
                title={muted ? t.onboarding.unmute : t.onboarding.mute}
              >
                {muted ? <VolumeXIcon aria-hidden="true" /> : <Volume2Icon aria-hidden="true" />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => {
                  playStep(step);
                }}
                aria-label={t.onboarding.replay}
                title={t.onboarding.replay}
              >
                <RotateCcwIcon aria-hidden="true" />
              </Button>
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={finish}>
                {t.onboarding.skip}
              </Button>
              {step > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    goTo(step === 4 ? 3 : step === 3 ? 2 : 1);
                  }}
                >
                  <ArrowLeftIcon aria-hidden="true" />
                  {t.onboarding.back}
                </Button>
              )}
              {isLast ? (
                <Button type="button" size="sm" onClick={finish}>
                  <CheckIcon aria-hidden="true" />
                  {t.onboarding.finish}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    goTo(step === 1 ? 2 : step === 2 ? 3 : 4);
                  }}
                >
                  {t.onboarding.next}
                  <ArrowRightIcon aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
