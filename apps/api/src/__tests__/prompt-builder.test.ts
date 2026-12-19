import { DEFAULT_BUSINESS_HOURS } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import type { BookingChatContext, CatalogService } from '../modules/ai/llm-provider';
import { type PromptInput, buildSystemPrompt } from '../modules/ai/prompt-builder';

const SERVICES: CatalogService[] = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'Teeth cleaning',
    description: null,
    durationMinutes: 45,
    priceMinor: 2_500,
    currency: 'USD',
  },
];

const BOOKING: BookingChatContext = {
  bookingMode: 'HOURLY',
  today: '2026-12-19',
  nowIso: '2026-12-19T08:00:00.000Z',
  customerName: null,
  upcomingBookings: [],
  businessAddress: null,
  googleMapsUrl: null,
};

const BASE: PromptInput = {
  businessName: 'Smile Dental',
  personaName: 'Lilit',
  toneOfVoice: 'friendly_professional',
  supportedLanguages: ['en', 'hy', 'ru'],
  systemPromptOverride: null,
  fallbackMessage: null,
  timezone: 'Asia/Yerevan',
  businessHours: DEFAULT_BUSINESS_HOURS,
  isAfterHours: false,
  services: SERVICES,
  knowledgeChunks: [],
};

describe('buildSystemPrompt — production messaging rules', () => {
  it('forbids markdown and asks for plain text in messengers', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('MESSAGING FORMAT (WhatsApp / Instagram Direct)');
    expect(prompt).toContain('clean plain text only');
    expect(prompt).toMatch(/NEVER use markdown formatting symbols: no #, \*, \*\*, backticks/);
    expect(prompt).not.toContain('brief list');
  });

  it('presents an honest 24/7 digital-assistant identity and never closes the chat', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toContain('24/7 digital assistant of "Smile Dental"');
    expect(prompt).toMatch(/AI, a bot or a robot/);
    expect(prompt).toContain('NEVER CLOSE THE CHAT');
  });

  it('adds Choice Close, Book First / Clarify Later and referral tagging with booking tools', () => {
    const prompt = buildSystemPrompt({ ...BASE, booking: BOOKING });
    expect(prompt).toContain('CHOICE CLOSE');
    expect(prompt).toContain('offer 2 concrete options when available');
    expect(prompt).toContain('or the single available option if only 1 exists');
    expect(prompt).toContain('never invent a slot not returned by check_availability');
    expect(prompt).toContain('BOOK FIRST, CLARIFY LATER');
    expect(prompt).toMatch(/do NOT hand off[\s\S]*add the question to the booking `notes`/);
    expect(prompt).toContain('`[Friend / Referral: <referrer name>]`');
  });

  it('omits booking-tool rules when booking is disabled', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).not.toContain('CHOICE CLOSE');
    expect(prompt).not.toContain('[Friend / Referral');
  });

  it('keeps Armenian replies in Armenian script', () => {
    const prompt = buildSystemPrompt(BASE);
    expect(prompt).toMatch(/ALWAYS reply in clean, correct Armenian script/);
    expect(prompt).toMatch(/Armenian replies stay strictly in Armenian script/);
  });

  it('adds the Arabic dialect rule only when Arabic is supported', () => {
    expect(buildSystemPrompt(BASE)).not.toContain('ARABIC:');
    const prompt = buildSystemPrompt({ ...BASE, supportedLanguages: ['en', 'ar'] });
    expect(prompt).toContain('ARABIC:');
    expect(prompt).toMatch(/regional dialects \(Gulf, Levantine, Egyptian, Maghrebi\)/);
    expect(prompt).toContain('Arabic (العربية, incl. regional dialects)');
  });

  it('describes STT input and switches the reply rule on voiceReplyEnabled', () => {
    const text = buildSystemPrompt(BASE);
    expect(text).toContain('speech-to-text transcripts');
    expect(text).toContain('Reply with concise written text.');
    expect(text).not.toContain('Voice replies are ACTIVE');
    expect(buildSystemPrompt({ ...BASE, voiceReplyEnabled: false })).toBe(text);

    const voice = buildSystemPrompt({ ...BASE, voiceReplyEnabled: true });
    expect(voice).toContain('Voice replies are ACTIVE');
    expect(voice).not.toContain('Reply with concise written text.');
  });

  it('limits human handoff to explicit requests, upset clients and media needing review', () => {
    const prompt = buildSystemPrompt({ ...BASE, humanHandoffAvailable: true });
    expect(prompt).toContain('explicitly asks for a human');
    expect(prompt).toContain('upset or complaining');
    expect(prompt).toContain('image, file or lab result that needs human review');
    expect(prompt).toContain('minor details missing from the knowledge base');
  });

  it('is deterministic for identical input', () => {
    const input = { ...BASE, booking: BOOKING, humanHandoffAvailable: true, voiceReplyEnabled: true };
    expect(buildSystemPrompt(input)).toBe(buildSystemPrompt(input));
  });
});
