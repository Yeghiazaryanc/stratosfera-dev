import { createHash } from 'node:crypto';
import type {
  AnalyzeImageInput,
  AnalyzeImageOutput,
  MediaProvider,
  SynthesizeSpeechInput,
  SynthesizeSpeechOutput,
  TranscribeAudioInput,
  TranscribeAudioOutput,
} from './media-provider';

/**
 * Deterministic, offline media provider for dev / demo / CI: image and voice
 * flows work end-to-end without API keys and give the same output for the
 * same input.
 */

type MockLang = 'hy' | 'ru' | 'en';

function mockLang(hint: string): MockLang {
  const base = hint.toLowerCase().slice(0, 2);
  return base === 'hy' || base === 'ru' ? base : 'en';
}

/** Reference photo archetypes; the descriptions name catalog-style services. */
export const MOCK_VISION_DESCRIPTIONS: readonly Readonly<Record<MockLang, string>>[] = [
  {
    en: 'Reference photo of a hairstyle: shoulder-length hair with a soft balayage hair coloring in caramel tones and light layered haircut. The customer likely wants a similar hair coloring and haircut.',
    ru: 'Фото-референс прически: волосы до плеч с мягким окрашиванием балаяж в карамельных тонах и лёгкой многослойной стрижкой. Клиент, вероятно, хочет похожее окрашивание и стрижку.',
    hy: 'Սանրվածքի օրինակ լուսանկար՝ ուսերին հասնող մազեր, կարամելային երանգներով բալայաժ մազերի ներկում և թեթև շերտավոր սանրվածք։ Հաճախորդը հավանաբար ցանկանում է նման ներկում և սանրվածք։',
  },
  {
    en: 'Close-up photo of a smile: slightly yellowish front teeth with no visible damage. The customer is likely interested in professional teeth whitening or a dental check-up and cleaning.',
    ru: 'Фото улыбки крупным планом: слегка желтоватые передние зубы без видимых повреждений. Клиента, вероятно, интересует профессиональное отбеливание или осмотр и чистка.',
    hy: 'Ժպիտի խոշոր պլանի լուսանկար՝ թեթևակի դեղնավուն առջևի ատամներ, առանց տեսանելի վնասվածքի։ Հաճախորդին հավանաբար հետաքրքրում է ատամների սպիտակեցում կամ զննում և մաքրում։',
  },
  {
    en: 'Photo of a bright double room with a large bed, a balcony and a mountain view. The customer is likely asking about booking a similar room and its price per night.',
    ru: 'Фото светлого двухместного номера с большой кроватью, балконом и видом на горы. Клиент, вероятно, спрашивает о бронировании похожего номера и цене за ночь.',
    hy: 'Լուսավոր երկտեղանոց սենյակի լուսանկար՝ մեծ մահճակալով, պատշգամբով և լեռնային տեսարանով։ Հաճախորդը հավանաբար հարցնում է նման սենյակի ամրագրման և մեկ գիշերվա գնի մասին։',
  },
];

/** Price inquiries per language; picked by a `hy-` / `ru-` / `en-` filename prefix. */
export const MOCK_TRANSCRIPTS: Readonly<Record<MockLang, string>> = {
  hy: 'Բարև Ձեզ, որքա՞ն արժե կանացի սանրվածքը և վաղը ազատ ժամ ունե՞ք։',
  ru: 'Здравствуйте, сколько стоит женская стрижка и есть ли свободное время завтра?',
  en: "Hi, how much is a women's haircut and do you have a free slot tomorrow?",
};

const WAV_SAMPLE_RATE = 16_000;
const CHIME_SECONDS = 0.6;

/** Index into the vision archetypes from the image content hash (deterministic). */
export function mockVisionIndex(imageBuffer: Buffer): number {
  const digest = createHash('sha256').update(imageBuffer).digest();
  return (digest[0] ?? 0) % MOCK_VISION_DESCRIPTIONS.length;
}

function transcriptLangFromFilename(filename: string): MockLang {
  const lower = filename.toLowerCase();
  if (lower.startsWith('hy')) return 'hy';
  if (lower.startsWith('ru')) return 'ru';
  return 'en';
}

/**
 * Builds a valid 16-bit PCM mono WAV: a soft two-tone chime (A5 → E6) with a
 * fade in / out, so `<audio controls>` plays it cleanly.
 */
export function buildChimeWav(seconds: number = CHIME_SECONDS): Buffer {
  const samples = Math.round(WAV_SAMPLE_RATE * seconds);
  const dataBytes = samples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16); // PCM chunk size
  wav.writeUInt16LE(1, 20); // PCM format
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(WAV_SAMPLE_RATE, 24);
  wav.writeUInt32LE(WAV_SAMPLE_RATE * 2, 28); // byte rate
  wav.writeUInt16LE(2, 32); // block align
  wav.writeUInt16LE(16, 34); // bits per sample
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(dataBytes, 40);

  const half = samples / 2;
  for (let i = 0; i < samples; i++) {
    const t = i / WAV_SAMPLE_RATE;
    const freq = i < half ? 880 : 1318.5;
    const envelope =
      Math.min(1, i / 400, (samples - i) / 1600) * Math.exp((-3 * (i % half)) / half);
    const sample = Math.round(Math.sin(2 * Math.PI * freq * t) * envelope * 0.25 * 32_767);
    wav.writeInt16LE(sample, 44 + i * 2);
  }
  return wav;
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('Media request aborted');
}

export class MockMediaProvider implements MediaProvider {
  readonly mode = 'mock' as const;

  analyzeImage(input: AnalyzeImageInput, signal: AbortSignal): Promise<AnalyzeImageOutput> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    const archetype = MOCK_VISION_DESCRIPTIONS[mockVisionIndex(input.imageBuffer)];
    const description = archetype?.[mockLang(input.languageHint)] ?? '';
    return Promise.resolve({
      description,
      tokenUsage: {
        model: 'mock-vision',
        promptTokens: 85,
        completionTokens: Math.ceil(description.length / 4),
        estimatedCostUsdMicros: 0,
      },
    });
  }

  transcribeAudio(
    input: TranscribeAudioInput,
    signal: AbortSignal,
  ): Promise<TranscribeAudioOutput> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    const lang = transcriptLangFromFilename(input.filename);
    return Promise.resolve({
      transcript: MOCK_TRANSCRIPTS[lang],
      detectedLanguage: lang,
      durationSec: Math.max(1, Math.round(input.audioBuffer.byteLength / 16_000)),
    });
  }

  synthesizeSpeech(
    _input: SynthesizeSpeechInput,
    signal: AbortSignal,
  ): Promise<SynthesizeSpeechOutput> {
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return Promise.resolve({
      audioBuffer: buildChimeWav(),
      mimeType: 'audio/wav',
      durationSec: CHIME_SECONDS,
    });
  }
}
