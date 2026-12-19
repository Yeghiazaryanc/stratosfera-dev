'use client';

import {
  type MediaKind,
  SANDBOX_AUDIO_MAX_BYTES,
  SANDBOX_IMAGE_MAX_BYTES,
  SANDBOX_IMAGE_MIME_TYPES,
  SANDBOX_MESSAGE_MAX_LENGTH,
} from '@stratosfera/shared';
import {
  AudioLinesIcon,
  ImageIcon,
  ImagePlusIcon,
  Loader2Icon,
  MicIcon,
  SendIcon,
  SquareIcon,
  Volume2Icon,
  XIcon,
} from 'lucide-react';
import Link from 'next/link';
import { type ChangeEvent, type KeyboardEvent, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { formatElapsed, mimeEssence, useVoiceRecorder } from '@/hooks/use-voice-recorder';
import { formatBytes } from '@/lib/format';
import { useI18n } from '@/lib/i18n/context';
import { fmt } from '@/lib/i18n/format';
import { cn } from '@/lib/utils';

export interface ComposerMedia {
  file: File;
  kind: MediaKind;
  caption: string;
  voiceReply: boolean;
}

const IMAGE_ACCEPT = SANDBOX_IMAGE_MIME_TYPES.join(',');
const IMAGE_MIMES: readonly string[] = SANDBOX_IMAGE_MIME_TYPES;

export function ChatComposer({
  disabled,
  pending,
  onSend,
  onSendMedia,
  mediaEnabled,
}: {
  disabled: boolean;
  pending: boolean;
  /** Resolves true when the message was accepted (input is then cleared). */
  onSend: (body: string) => Promise<boolean>;
  /** Resolves true when the photo / voice note was accepted (attachment is then cleared). */
  onSendMedia: (media: ComposerMedia) => Promise<boolean>;
  /** Tenant's "Image & voice understanding" setting; null while unknown. */
  mediaEnabled: boolean | null;
}) {
  const { t } = useI18n();
  const ids = useId();
  const [value, setValue] = useState('');
  const [attachment, setAttachment] = useState<{ file: File; kind: MediaKind } | null>(null);
  const [voiceReply, setVoiceReply] = useState(false);
  const [notice, setNotice] = useState<{ text: string; offerAudioPicker: boolean } | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const recorder = useVoiceRecorder();
  const recording = recorder.state.status !== 'idle';

  const trimmed = value.trim();
  const locked = disabled || pending;
  const mediaLocked = locked || recording || mediaEnabled !== true;
  const canSend = !locked && !recording && (attachment !== null || trimmed.length > 0);

  const attach = (file: File, kind: MediaKind) => {
    const limit = kind === 'IMAGE' ? SANDBOX_IMAGE_MAX_BYTES : SANDBOX_AUDIO_MAX_BYTES;
    const type = mimeEssence(file.type);
    const typeOk =
      kind === 'IMAGE' ? IMAGE_MIMES.includes(type) : type === '' || type.startsWith('audio/');
    if (!typeOk) {
      setNotice({ text: t.sandbox.mediaUnsupported, offerAudioPicker: false });
      return;
    }
    if (file.size > limit) {
      setNotice({
        text: kind === 'IMAGE' ? t.sandbox.imageTooLarge : t.sandbox.audioTooLarge,
        offerAudioPicker: false,
      });
      return;
    }
    setNotice(null);
    setAttachment({ file, kind });
  };

  const onPicked = (kind: MediaKind) => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file !== undefined) attach(file, kind);
  };

  const openAudioPicker = () => {
    audioInputRef.current?.click();
  };

  const toggleRecording = async () => {
    if (recorder.state.status === 'recording') {
      recorder.stop();
      return;
    }
    if (mediaLocked) return;
    setNotice(null);
    const result = await recorder.start((file) => {
      attach(file, 'AUDIO');
    });
    if (result.ok) return;
    if (result.reason === 'unsupported') {
      // No recorder in this browser: the click maps directly to "choose a file".
      openAudioPicker();
      return;
    }
    // Mic denied / unavailable: explain inline; the notice's button opens the
    // picker on the user's next click (never a surprise file dialog).
    setNotice({ text: t.sandbox.micBlocked, offerAudioPicker: true });
  };

  const submit = async () => {
    if (!canSend) return;
    if (attachment !== null) {
      const accepted = await onSendMedia({ ...attachment, caption: trimmed, voiceReply });
      if (accepted) {
        setAttachment(null);
        setValue('');
      }
      return;
    }
    if (await onSend(trimmed)) setValue('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts a newline; ignore IME composition.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const noticeId = `${ids}-notice`;
  const voiceToggleId = `${ids}-voice-reply`;

  return (
    <form
      className="flex max-w-full min-w-0 flex-col gap-2 border-t bg-card px-2.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:p-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {mediaEnabled === false && (
        <p className="min-w-0 text-xs break-words text-muted-foreground">
          {t.sandbox.visionOffHint}{' '}
          <Link
            href="/ai-config"
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            {t.sandbox.visionOffLink}
          </Link>
        </p>
      )}

      {notice !== null && (
        <div
          id={noticeId}
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-warning-soft px-2.5 py-1.5 text-xs text-warning-soft-foreground"
        >
          <span className="min-w-0 flex-1 basis-40 break-words">{notice.text}</span>
          {notice.offerAudioPicker && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={openAudioPicker}
              disabled={mediaLocked}
            >
              {t.sandbox.pickAudio}
            </Button>
          )}
        </div>
      )}

      {recorder.state.status === 'recording' && (
        <p
          className="flex min-w-0 items-center gap-2 text-xs font-medium text-destructive"
          role="status"
        >
          <span
            className="size-2 shrink-0 animate-pulse rounded-full bg-destructive"
            aria-hidden="true"
          />
          {fmt(t.sandbox.recording, { time: formatElapsed(recorder.state.elapsedMs) })}
        </p>
      )}

      {attachment !== null && (
        <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
          <span className="flex max-w-full min-w-0 flex-1 basis-40 items-center gap-1.5 rounded-full border bg-muted px-2.5 py-1 text-xs">
            {attachment.kind === 'IMAGE' ? (
              <ImageIcon className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AudioLinesIcon className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 truncate" title={attachment.file.name}>
              {attachment.file.name}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatBytes(attachment.file.size)}
            </span>
            <button
              type="button"
              className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-background focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              onClick={() => {
                setAttachment(null);
              }}
              disabled={pending}
              aria-label={t.sandbox.removeAttachment}
            >
              <XIcon className="size-3.5" aria-hidden="true" />
            </button>
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-xs">
            <Switch
              id={voiceToggleId}
              checked={voiceReply}
              onCheckedChange={setVoiceReply}
              disabled={pending}
              aria-label={t.sandbox.voicePreviewHint}
            />
            <label
              htmlFor={voiceToggleId}
              className="flex items-center gap-1"
              title={t.sandbox.voicePreviewHint}
            >
              <Volume2Icon className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{t.sandbox.voicePreview}</span>
            </label>
          </span>
        </div>
      )}

      <div className="flex max-w-full min-w-0 items-end gap-1 sm:gap-1.5">
        <input
          ref={imageInputRef}
          type="file"
          accept={IMAGE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={onPicked('IMAGE')}
        />
        <input
          ref={audioInputRef}
          type="file"
          accept="audio/*"
          capture="user"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={onPicked('AUDIO')}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0"
          disabled={mediaLocked}
          aria-label={t.sandbox.attachImage}
          title={t.sandbox.attachImage}
          onClick={() => imageInputRef.current?.click()}
        >
          <ImagePlusIcon aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant={recorder.state.status === 'recording' ? 'destructive' : 'ghost'}
          size="icon"
          className="shrink-0"
          disabled={
            recorder.state.status === 'starting' ||
            (recorder.state.status !== 'recording' && mediaLocked)
          }
          aria-label={
            recorder.state.status === 'recording' ? t.sandbox.stopRecording : t.sandbox.recordVoice
          }
          aria-pressed={recorder.state.status === 'recording'}
          title={
            recorder.state.status === 'recording' ? t.sandbox.stopRecording : t.sandbox.recordVoice
          }
          onClick={() => void toggleRecording()}
        >
          {recorder.state.status === 'starting' ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : recorder.state.status === 'recording' ? (
            <SquareIcon aria-hidden="true" />
          ) : (
            <MicIcon aria-hidden="true" />
          )}
        </Button>
        <label htmlFor="sandbox-input" className="sr-only">
          {t.sandbox.composerLabel}
        </label>
        <Textarea
          dir="auto"
          id="sandbox-input"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
          onKeyDown={onKeyDown}
          placeholder={
            attachment === null ? t.sandbox.composerPlaceholder : t.sandbox.captionPlaceholder
          }
          aria-describedby={cn('sandbox-input-hint', notice !== null && noticeId)}
          maxLength={SANDBOX_MESSAGE_MAX_LENGTH}
          rows={1}
          disabled={locked || recording}
          className="max-h-40 min-h-11 min-w-0 flex-1 resize-none px-2.5 placeholder:truncate sm:px-3 md:min-h-9"
        />
        <span id="sandbox-input-hint" className="sr-only">
          {t.sandbox.composerHint}
        </span>
        <Button
          type="submit"
          size="icon"
          className="shrink-0"
          disabled={!canSend}
          aria-label={t.sandbox.send}
        >
          {pending ? (
            <Loader2Icon className="animate-spin" aria-hidden="true" />
          ) : (
            <SendIcon aria-hidden="true" />
          )}
        </Button>
      </div>
    </form>
  );
}
