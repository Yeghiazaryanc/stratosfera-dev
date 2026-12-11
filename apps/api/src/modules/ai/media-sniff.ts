import type { SandboxMediaMime } from '@stratosfera/shared';

/**
 * Pure magic-byte sniffing for sandbox uploads. The declared MIME type and
 * file extension are never trusted on their own.
 */

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((b, i) => bytes[i] === b);
}

/** Detected container type, or `null` when the bytes match no allowed format. */
export function sniffMediaType(bytes: Uint8Array): SandboxMediaMime | null {
  if (bytes.length < 12) return null;
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) return 'image/webp';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'audio/wav';
  if (startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'audio/webm'; // EBML (WebM / Matroska)
  if (ascii(bytes, 0, 'OggS')) return 'audio/ogg';
  if (ascii(bytes, 4, 'ftyp')) return 'audio/mp4';
  if (ascii(bytes, 0, 'ID3')) return 'audio/mpeg';
  // MPEG audio frame sync (11 set bits), layer bits != 00.
  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0 && (b1 & 0x06) !== 0) return 'audio/mpeg';
  return null;
}

/** Normalises declared aliases browsers send (`audio/x-wav`, `audio/mp3`, …). */
export function normalizeDeclaredMime(declared: string): string {
  const essence = declared.split(';')[0]?.trim().toLowerCase() ?? '';
  switch (essence) {
    case 'audio/x-wav':
    case 'audio/wave':
    case 'audio/vnd.wave':
      return 'audio/wav';
    case 'audio/mp3':
    case 'audio/mpeg3':
      return 'audio/mpeg';
    case 'audio/x-m4a':
    case 'audio/m4a':
    case 'video/mp4':
      return 'audio/mp4';
    case 'video/webm':
      return 'audio/webm';
    case 'image/jpg':
      return 'image/jpeg';
    default:
      return essence;
  }
}

export const MEDIA_EXT_BY_MIME: Readonly<Record<SandboxMediaMime, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
};
