'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** Hard cap per voice note (also keeps uploads well under the 10 MB limit). */
export const VOICE_NOTE_MAX_MS = 2 * 60 * 1000;

const RECORDER_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
};

/** `audio/webm;codecs=opus` → `audio/webm` (the API allow-list compares the essence). */
export function mimeEssence(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    // `mediaDevices` is absent on insecure (non-HTTPS) origins despite its DOM type.
    'mediaDevices' in navigator &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

function pickRecorderMime(): string | undefined {
  return RECORDER_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
}

export type VoiceRecorderState =
  { status: 'idle' } | { status: 'starting' } | { status: 'recording'; elapsedMs: number };

export type StartResult = { ok: true } | { ok: false; reason: 'unsupported' | 'denied' };

/**
 * Microphone voice-note recorder. `start()` must be called from a user
 * gesture; the stream is released on stop, on the 2-minute cap and on unmount.
 */
export function useVoiceRecorder() {
  const [state, setState] = useState<VoiceRecorderState>({ status: 'idle' });
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  const release = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder !== null && recorder.state !== 'inactive') recorder.stop();
  }, []);

  // Device cleanup only (no data fetching): never leave the microphone on.
  useEffect(
    () => () => {
      const recorder = recorderRef.current;
      if (recorder !== null) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      release();
    },
    [release],
  );

  const start = useCallback(
    async (onRecorded: (file: File) => void): Promise<StartResult> => {
      if (!isVoiceRecordingSupported()) return { ok: false, reason: 'unsupported' };
      if (recorderRef.current !== null) return { ok: true };
      setState({ status: 'starting' });
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err: unknown) {
        // NotAllowedError / NotFoundError / NotReadableError / SecurityError /
        // OverconstrainedError: all mean "no usable microphone" for the user.
        setState({ status: 'idle' });
        if (err instanceof DOMException || err instanceof TypeError) {
          return { ok: false, reason: 'denied' };
        }
        throw err;
      }
      const mime = pickRecorderMime();
      const recorder = new MediaRecorder(
        stream,
        mime === undefined ? undefined : { mimeType: mime },
      );
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const type = mimeEssence(
          recorder.mimeType !== '' ? recorder.mimeType : (mime ?? 'audio/webm'),
        );
        release();
        setState({ status: 'idle' });
        if (chunks.length === 0) return;
        const ext = EXT_BY_MIME[type] ?? 'webm';
        onRecorded(new File([new Blob(chunks, { type })], `voice-note.${ext}`, { type }));
      };
      streamRef.current = stream;
      recorderRef.current = recorder;
      const startedAt = Date.now();
      recorder.start(1000);
      setState({ status: 'recording', elapsedMs: 0 });
      timerRef.current = window.setInterval(() => {
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= VOICE_NOTE_MAX_MS) stop();
        else setState({ status: 'recording', elapsedMs });
      }, 250);
      return { ok: true };
    },
    [release, stop],
  );

  return { state, start, stop };
}

export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60))}:${String(total % 60).padStart(2, '0')}`;
}
