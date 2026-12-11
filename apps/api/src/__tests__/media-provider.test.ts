import { AppError } from '@stratosfera/shared';
import { MulterError } from 'multer';
import { describe, expect, it } from 'vitest';
import { mapMultipartError } from '../middleware/multipart';
import { MediaProviderError } from '../modules/ai/media-provider';
import { normalizeDeclaredMime, sniffMediaType } from '../modules/ai/media-sniff';
import {
  MOCK_TRANSCRIPTS,
  MOCK_VISION_DESCRIPTIONS,
  MockMediaProvider,
  buildChimeWav,
} from '../modules/ai/mock-media-provider';
import { OpenAiMediaProvider } from '../modules/ai/openai-media-provider';
import { validateSandboxUpload } from '../modules/sandbox/sandbox.service';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 1, 2, 3, 4,
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 1, 0x42, 0xf7, 0x81]);
const signal = () => AbortSignal.timeout(5_000);

describe('MockMediaProvider', () => {
  const provider = new MockMediaProvider();

  it('synthesizes a valid, playable 16-bit PCM mono WAV', async () => {
    const out = await provider.synthesizeSpeech(
      { text: 'Hello', voice: 'alloy', language: 'en' },
      signal(),
    );
    const wav = out.audioBuffer;
    expect(out.mimeType).toBe('audio/wav');
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
    expect(wav.readUInt16LE(20)).toBe(1); // PCM
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.toString('ascii', 36, 40)).toBe('data');
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(sniffMediaType(wav)).toBe('audio/wav');
    // Not silence: the chime has audible samples.
    let peak = 0;
    for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
    expect(peak).toBeGreaterThan(1_000);
    // Length scales with the requested duration (16 kHz × 2 bytes).
    expect(buildChimeWav(1).length).toBe(44 + 32_000);
  });

  it('describes images deterministically in the hinted language', async () => {
    const first = await provider.analyzeImage(
      { imageBuffer: PNG, mimeType: 'image/png', prompt: 'x', languageHint: 'ru' },
      signal(),
    );
    const again = await provider.analyzeImage(
      { imageBuffer: PNG, mimeType: 'image/png', prompt: 'y', languageHint: 'ru' },
      signal(),
    );
    expect(first.description).toBe(again.description);
    expect(MOCK_VISION_DESCRIPTIONS.map((d) => d.ru)).toContain(first.description);
    expect(first.tokenUsage.estimatedCostUsdMicros).toBe(0);
  });

  it('transcribes with a deterministic, filename-hinted language', async () => {
    const hy = await provider.transcribeAudio(
      { audioBuffer: WEBM, mimeType: 'audio/webm', filename: 'hy-note.webm' },
      signal(),
    );
    expect(hy).toMatchObject({ transcript: MOCK_TRANSCRIPTS.hy, detectedLanguage: 'hy' });
    const fallback = await provider.transcribeAudio(
      { audioBuffer: WEBM, mimeType: 'audio/webm', filename: 'voice-note.webm' },
      signal(),
    );
    expect(fallback.transcript).toBe(MOCK_TRANSCRIPTS.en);
  });

  it('honours an aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      provider.synthesizeSpeech({ text: 'x', voice: 'alloy', language: 'en' }, controller.signal),
    ).rejects.toThrow();
  });
});

/** JSON request body as text ('' for FormData / binary bodies). */
function textBody(captured: Captured | undefined): string {
  const body = captured?.init?.body;
  return typeof body === 'string' ? body : '';
}

interface Captured {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(respond: (url: string) => Response, captured: Captured[]): typeof fetch {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    captured.push({ url, init });
    return Promise.resolve(respond(url));
  };
}

function provider(fetchFn: typeof fetch, timeoutMs?: number): OpenAiMediaProvider {
  return new OpenAiMediaProvider({
    apiKey: 'sk-test',
    baseUrl: 'https://api.openai.test/v1/',
    visionModel: 'gpt-4o-mini',
    sttModel: 'gpt-4o-mini-transcribe',
    ttsModel: 'gpt-4o-mini-tts',
    fetchFn,
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
}

describe('OpenAiMediaProvider (injected fetch)', () => {
  it('Vision: sends a base64 data-URI image to chat completions and parses usage', async () => {
    const captured: Captured[] = [];
    const fetchFn = fakeFetch(
      () =>
        Response.json({
          model: 'gpt-4o-mini-2024-07-18',
          choices: [{ message: { content: ' A balayage hair coloring reference. ' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 50 },
        }),
      captured,
    );
    const out = await provider(fetchFn).analyzeImage(
      { imageBuffer: JPEG, mimeType: 'image/jpeg', prompt: 'What is this?', languageHint: 'hy' },
      signal(),
    );
    expect(out.description).toBe('A balayage hair coloring reference.');
    expect(out.tokenUsage).toMatchObject({ promptTokens: 1000, completionTokens: 50 });
    expect(out.tokenUsage.estimatedCostUsdMicros).toBe(180); // 1000×0.15 + 50×0.6
    expect(captured[0]?.url).toBe('https://api.openai.test/v1/chat/completions');
    const body = textBody(captured[0]);
    expect(body).toContain(`data:image/jpeg;base64,${JPEG.toString('base64')}`);
    expect(new Headers(captured[0]?.init?.headers).get('authorization')).toBe('Bearer sk-test');
  });

  it('STT: posts multipart/form-data to /audio/transcriptions', async () => {
    const captured: Captured[] = [];
    const fetchFn = fakeFetch(() => Response.json({ text: ' Բարև, գինը որքա՞ն է ' }), captured);
    const out = await provider(fetchFn).transcribeAudio(
      { audioBuffer: WEBM, mimeType: 'audio/webm', filename: 'voice-note.webm' },
      signal(),
    );
    expect(out.transcript).toBe('Բարև, գինը որքա՞ն է');
    expect(captured[0]?.url).toBe('https://api.openai.test/v1/audio/transcriptions');
    const form = captured[0]?.init?.body;
    expect(form).toBeInstanceOf(FormData);
    if (form instanceof FormData) {
      expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
      expect(form.get('file')).toBeInstanceOf(Blob);
    }
  });

  it('TTS: returns the MP3 bytes from /audio/speech', async () => {
    const mp3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 1, 2, 3]);
    const captured: Captured[] = [];
    const fetchFn = fakeFetch(
      () => new Response(new Uint8Array(mp3), { headers: { 'content-type': 'audio/mpeg' } }),
      captured,
    );
    const out = await provider(fetchFn).synthesizeSpeech(
      { text: 'Hello there', voice: 'nova', language: 'en' },
      signal(),
    );
    expect(out.mimeType).toBe('audio/mpeg');
    expect(out.audioBuffer.equals(mp3)).toBe(true);
    expect(JSON.parse(textBody(captured[0]))).toMatchObject({
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
      input: 'Hello there',
      response_format: 'mp3',
    });
  });

  it('maps HTTP errors, malformed responses and timeouts to MediaProviderError', async () => {
    const http = provider(fakeFetch(() => new Response('nope', { status: 429 }), []));
    await expect(
      http.synthesizeSpeech({ text: 'x', voice: 'alloy', language: 'en' }, signal()),
    ).rejects.toMatchObject({ name: 'MediaProviderError', kind: 'http', httpStatus: 429 });

    const shape = provider(fakeFetch(() => Response.json({ unexpected: true }), []));
    await expect(
      shape.transcribeAudio(
        { audioBuffer: WEBM, mimeType: 'audio/webm', filename: 'a.webm' },
        signal(),
      ),
    ).rejects.toMatchObject({ kind: 'invalid_response' });

    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'TimeoutError'));
        });
      });
    await expect(
      provider(hanging, 20).analyzeImage(
        { imageBuffer: PNG, mimeType: 'image/png', prompt: 'x', languageHint: 'en' },
        signal(),
      ),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof MediaProviderError && err.kind === 'timeout',
    );
  });
});

describe('media sniffing & upload validation', () => {
  it('detects formats from magic bytes only', () => {
    expect(sniffMediaType(PNG)).toBe('image/png');
    expect(sniffMediaType(JPEG)).toBe('image/jpeg');
    expect(sniffMediaType(WEBM)).toBe('audio/webm');
    expect(sniffMediaType(Buffer.from('OggS\0\x02\0\0\0\0\0\0\0\0', 'latin1'))).toBe('audio/ogg');
    expect(sniffMediaType(Buffer.from('\0\0\0\x20ftypM4A \0\0', 'latin1'))).toBe('audio/mp4');
    expect(sniffMediaType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(sniffMediaType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeNull();
    expect(normalizeDeclaredMime('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(normalizeDeclaredMime('audio/x-wav')).toBe('audio/wav');
  });

  it('rejects spoofed types and enforces per-kind size limits', () => {
    expect(() =>
      validateSandboxUpload({ buffer: PNG, mimetype: 'audio/webm', originalname: 'x.webm' }),
    ).toThrow(AppError);
    expect(() =>
      validateSandboxUpload({
        buffer: Buffer.from('<html><script>alert(1)</script></html>'),
        mimetype: 'image/png',
        originalname: 'x.png',
      }),
    ).toThrow(AppError);
    const sixMb = Buffer.concat([JPEG, Buffer.alloc(6 * 1024 * 1024)]);
    expect(() =>
      validateSandboxUpload({ buffer: sixMb, mimetype: 'image/jpeg', originalname: 'a.jpg' }),
    ).toThrow(expect.objectContaining({ code: 'PAYLOAD_TOO_LARGE' }));
    const ok = validateSandboxUpload({
      buffer: WEBM,
      mimetype: 'audio/webm;codecs=opus',
      originalname: '../../etc/hy-passwd.webm',
    });
    expect(ok).toMatchObject({ kind: 'AUDIO', mimeType: 'audio/webm', ext: 'webm' });
    expect(ok.filename).toBe('voice-note.webm');
    expect(
      validateSandboxUpload({ buffer: WEBM, mimetype: '', originalname: 'ru-q.webm' }).filename,
    ).toBe('ru-note.webm');
  });
});

describe('mapMultipartError', () => {
  it('maps multer limits to 413 / 400 envelopes, never 500', () => {
    const tooLarge = mapMultipartError(new MulterError('LIMIT_FILE_SIZE', 'file'), 'Too big');
    expect(tooLarge).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413, message: 'Too big' });
    for (const code of [
      'LIMIT_UNEXPECTED_FILE',
      'LIMIT_FILE_COUNT',
      'LIMIT_FIELD_KEY',
      'LIMIT_FIELD_VALUE',
      'LIMIT_FIELD_COUNT',
      'LIMIT_PART_COUNT',
    ] as const) {
      expect(mapMultipartError(new MulterError(code), 'x')).toMatchObject({ status: 400 });
    }
    expect(mapMultipartError(new Error('Unexpected end of form'), 'x')).toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  });
});
