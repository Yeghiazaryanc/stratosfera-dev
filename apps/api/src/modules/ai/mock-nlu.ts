import type { CatalogService } from './llm-provider';

/** Shared deterministic text helpers for the offline mock LLM (reply + booking agent). */

export interface NormalizedText {
  text: string;
  tokens: readonly string[];
}

export function normalize(raw: string): NormalizedText {
  // Strip Armenian intra-word punctuation (՞ ՛ ՜) and Latin "@" (= "ը").
  const text = raw.toLowerCase().replace(/[՛-՞@]/g, '');
  return { text, tokens: text.split(/[^\p{L}]+/u).filter((t) => t.length > 0) };
}

export function matchesKeyword({ text, tokens }: NormalizedText, keyword: string): boolean {
  if (keyword.includes(' ')) return text.includes(keyword);
  return tokens.some((t) => (keyword.length <= 2 ? t === keyword : t.startsWith(keyword)));
}

/** Service categories: customer keywords → words that identify the service by name. */
const SERVICE_CATEGORIES: readonly {
  keywords: readonly string[];
  nameAnchors: readonly string[];
}[] = [
  {
    keywords: [
      'haircut',
      'hair cut',
      'sanrvacq',
      'sanrvac',
      'sanrvel',
      'սանրվ',
      'стрижк',
      'подстри',
    ],
    nameAnchors: ['haircut', 'սանրվածք', 'стрижк'],
  },
  {
    keywords: ['color', 'colour', 'dye', 'nerk', 'ներկ', 'окраш', 'покрас'],
    nameAnchors: ['color', 'colour', 'ներկ', 'окраш'],
  },
  {
    keywords: [
      'manicure',
      'nail',
      'manikyur',
      'maniqur',
      'մանիկյուր',
      'մատնահարդար',
      'маникюр',
      'ногт',
    ],
    nameAnchors: ['manicure', 'մատնահարդար', 'маникюр'],
  },
  {
    keywords: ['pedicure', 'pedikyur', 'պեդիկյուր', 'ոտնահարդար', 'педикюр'],
    nameAnchors: ['pedicure', 'ոտնահարդար', 'педикюр'],
  },
  {
    keywords: ['facial', 'face', 'demq', 'դեմք', 'лиц', 'чистк'],
    nameAnchors: ['facial', 'դեմք', 'лиц'],
  },
];

export function matchServices(
  input: NormalizedText,
  services: readonly CatalogService[],
): CatalogService[] {
  const anchors = SERVICE_CATEGORIES.filter((c) =>
    c.keywords.some((k) => matchesKeyword(input, k)),
  ).flatMap((c) => c.nameAnchors);
  return services.filter((s) => {
    const name = s.name.toLowerCase();
    return anchors.some((a) => name.includes(a));
  });
}
