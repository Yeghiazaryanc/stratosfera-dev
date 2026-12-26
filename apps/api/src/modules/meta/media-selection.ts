import type { MessageContentType } from '@stratosfera/shared';
import { z } from 'zod';

/** Photos and voice notes opened (paid Vision / STT calls, up to 20 s each) per AI turn. */
export const MAX_MEDIA_PER_TURN = 5;

const SkippedMetadataSchema = z.looseObject({ aiSkipped: z.literal(true) });

/** Left unopened by an earlier turn; no later turn opens it either. */
export function isSkippedMedia(mediaMetadata: unknown): boolean {
  return SkippedMetadataSchema.safeParse(mediaMetadata).success;
}

export interface MediaCandidate {
  id: string;
  contentType: MessageContentType;
  mediaStorageKey: string | null;
  mediaMimeType: string | null;
  mediaTranscript: string | null;
  mediaMetadata: unknown;
}

/**
 * Decides which files of a turn (oldest message first) the AI opens: voice notes
 * before photos, newest first. The rest is skipped for good.
 */
export function selectMedia(batch: readonly MediaCandidate[]): {
  open: ReadonlySet<string>;
  skip: string[];
} {
  const unread = batch
    .filter(
      (m) =>
        (m.contentType === 'IMAGE' || m.contentType === 'AUDIO') &&
        m.mediaStorageKey !== null &&
        m.mediaMimeType !== null &&
        m.mediaTranscript === null &&
        !isSkippedMedia(m.mediaMetadata),
    )
    .reverse();
  const ranked = [
    ...unread.filter((m) => m.contentType === 'AUDIO'),
    ...unread.filter((m) => m.contentType === 'IMAGE'),
  ].map((m) => m.id);
  return {
    open: new Set(ranked.slice(0, MAX_MEDIA_PER_TURN)),
    skip: ranked.slice(MAX_MEDIA_PER_TURN),
  };
}
