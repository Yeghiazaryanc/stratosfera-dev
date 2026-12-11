import type { MessageContentType } from '@stratosfera/shared';

export interface SamplePrompt {
  label: string;
  body: string;
  contentType: MessageContentType;
}

export const SAMPLE_PROMPTS: readonly SamplePrompt[] = [
  { label: 'KB · EN', body: 'Hi! Do you have parking near the studio?', contentType: 'TEXT' },
  { label: 'KB · HY', body: 'Պե՞տք է լվանալ մազերը ներկումից առաջ։', contentType: 'TEXT' },
  { label: 'KB · RU', body: 'Как можно оплатить?', contentType: 'TEXT' },
  { label: 'HY', body: 'Բարև Ձեզ, ինչքա՞ն արժե կանացի սանրվածքը։', contentType: 'TEXT' },
  { label: 'HY translit', body: 'barev, gner@ inchqan en?', contentType: 'TEXT' },
  { label: 'HY translit', body: 'barev, vaxy tex ka? manikyur uzum em', contentType: 'TEXT' },
  { label: 'RU', body: 'Здравствуйте! Сколько стоит маникюр?', contentType: 'TEXT' },
  { label: 'RU', body: 'Во сколько вы работаете в субботу?', contentType: 'TEXT' },
  {
    label: 'EN',
    body: 'Hi! How much is a haircut and how long does it take?',
    contentType: 'TEXT',
  },
  { label: 'EN', body: 'Can I book a facial for tomorrow?', contentType: 'TEXT' },
  { label: 'Photo', body: '[Customer sent a photo of a hairstyle]', contentType: 'IMAGE' },
];
