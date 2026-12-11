/**
 * Pure, dependency-free detection of price / service / availability inquiries
 * (HY script + Latin transliteration, RU, EN). Triggers Smart Follow-Up when
 * the turn ends without a booking. Deliberately keyword-based: no extra LLM
 * call per message.
 */

const PATTERNS: readonly RegExp[] = [
  // English
  /\b(price|prices|pricing|cost|costs|how much|fee|fees|rate|rates|tariff|quote|discount|package|packages)\b/iu,
  /\b(available|availability|free slot|free time|opening|appointment|book|booking|reserve|reservation|schedule)\b/iu,
  /\b(services|service list|menu|what do you offer|do you do|do you have)\b/iu,
  // Russian
  /(цен[аыуе]|стоит|стоимост|сколько|прайс|тариф|скидк|пакет)/iu,
  /(свобод|запис|бронир|окошк|время есть|расписани|услуг)/iu,
  // Armenian script
  /(գին|գներ|արժե|արժեք|ինչքան|որքան|զեղչ|փաթեթ)/iu,
  /(ազատ|ամրագր|գրանցվ|ժամ ունե|ծառայություն)/iu,
  // Armenian transliteration
  /\b(gin|giner|gner|arje|arjeq|inchqan|inchkan|vorqan|zexch)\b/iu,
  /\b(azat|amragr|grancv|jam unek|carayutyun|tsarayutyun)\b/iu,
];

export function isPriceOrAvailabilityInquiry(text: string): boolean {
  const normalized = text.normalize('NFC').replace(/@/gu, 'ը');
  return PATTERNS.some((pattern) => pattern.test(normalized) || pattern.test(text));
}
