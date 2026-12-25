import { FOLLOW_UP_MAX_WINDOW_MS, REVIEW_BOOSTER_DELAY_MS } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { followUpJobId, reviewDelayMs, reviewJobId } from '../modules/engagement/engagement-queue';
import { followUpText, reviewText } from '../modules/engagement/engagement-messages';
import {
  type FollowUpState,
  type ReviewState,
  decideFollowUp,
  decideReview,
} from '../modules/engagement/engagement-worker';
import { isPriceOrAvailabilityInquiry } from '../modules/engagement/intent';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const TWO_HOURS_AGO = new Date(NOW - 2 * 60 * 60 * 1000);

const eligible: FollowUpState = {
  found: true,
  humanMode: false,
  enabled: true,
  bookedSinceTrigger: false,
  repliedSinceTrigger: false,
  lastCustomerMessageAt: TWO_HOURS_AGO,
  alreadyClaimed: false,
};

describe('Smart Follow-Up decision', () => {
  it('fires once when the inquiry is still unbooked and unanswered', () => {
    expect(decideFollowUp(eligible, NOW)).toEqual({ send: true });
  });

  it.each([
    [{ humanMode: true }, 'human_mode'],
    [{ bookedSinceTrigger: true }, 'booked'],
    [{ repliedSinceTrigger: true }, 'replied'],
    [{ enabled: false }, 'disabled'],
    [{ found: false }, 'not_found'],
    [{ alreadyClaimed: true }, 'already_sent'],
    [{ lastCustomerMessageAt: new Date(NOW - FOLLOW_UP_MAX_WINDOW_MS) }, 'window_closed'],
    [{ lastCustomerMessageAt: new Date(NOW - 25 * 60 * 60 * 1000) }, 'window_closed'],
    [{ lastCustomerMessageAt: null }, 'window_closed'],
  ] as const)('skips when %o → %s', (patch, reason) => {
    expect(decideFollowUp({ ...eligible, ...patch }, NOW)).toEqual({ send: false, reason });
  });

  it('still fires just inside the 23.5 h window', () => {
    const state = {
      ...eligible,
      lastCustomerMessageAt: new Date(NOW - FOLLOW_UP_MAX_WINDOW_MS + 1),
    };
    expect(decideFollowUp(state, NOW)).toEqual({ send: true });
  });
});

describe('Review Booster decision', () => {
  const endAt = new Date('2026-12-14T10:00:00Z');
  const confirmed: ReviewState = {
    found: true,
    enabled: true,
    status: 'CONFIRMED',
    endAt,
    reviewUrl: 'https://g.page/r/aura/review',
    googleMapsUrl: 'https://maps.google.com/?cid=1',
    alreadyClaimed: false,
  };

  it('fires with reviewUrl, falling back to googleMapsUrl', () => {
    expect(decideReview(confirmed, endAt.toISOString())).toEqual({
      send: true,
      reviewLink: 'https://g.page/r/aura/review',
    });
    expect(decideReview({ ...confirmed, reviewUrl: null }, endAt.toISOString())).toEqual({
      send: true,
      reviewLink: 'https://maps.google.com/?cid=1',
    });
  });

  it.each([
    [{ status: 'CANCELLED' }, 'not_confirmed'],
    [{ endAt: new Date('2026-12-15T10:00:00Z') }, 'rescheduled'],
    [{ enabled: false }, 'disabled'],
    [{ found: false, endAt: null }, 'not_found'],
    [{ alreadyClaimed: true }, 'already_sent'],
    [{ reviewUrl: null, googleMapsUrl: null }, 'no_review_link'],
  ] as const)('skips when %o → %s', (patch, reason) => {
    expect(decideReview({ ...confirmed, ...patch }, endAt.toISOString())).toEqual({
      send: false,
      reason,
    });
  });
});

describe('engagement scheduling helpers', () => {
  it('uses deterministic job ids without ":"', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(followUpJobId(id)).toBe(`followup-${id}`);
    expect(reviewJobId(id)).toBe(`review-${id}`);
    expect(followUpJobId(id)).not.toContain(':');
  });

  it('schedules the review at endAt + 2h, never in the past', () => {
    const endAt = new Date(NOW);
    expect(reviewDelayMs(endAt, NOW)).toBe(REVIEW_BOOSTER_DELAY_MS);
    expect(reviewDelayMs(new Date(NOW - REVIEW_BOOSTER_DELAY_MS), NOW)).toBeNull();
  });

  it('renders localized follow-up / review texts with the link', () => {
    expect(followUpText('hy', 'Aura')).toMatch(/[Ա-և]/u);
    expect(followUpText('ru', 'Aura')).toContain('Aura');
    expect(reviewText('en', 'Aura', 'https://g.page/r/x')).toContain('https://g.page/r/x');
  });
});

describe('price / availability intent', () => {
  it.each([
    'How much is a haircut?',
    'what are your prices',
    'Do you have availability tomorrow?',
    'Сколько стоит маникюр?',
    'Есть свободное время в субботу?',
    'Որքա՞ն արժե սանրվածքը',
    'Վաղը ազատ ժամ ունե՞ք',
    'barev, gner@ inchqan en?',
  ])('detects %s', (text) => {
    expect(isPriceOrAvailabilityInquiry(text)).toBe(true);
  });

  it.each(['Thank you!', 'Спасибо, до встречи', 'Շնորհակալություն', 'ok'])('ignores %s', (text) => {
    expect(isPriceOrAvailabilityInquiry(text)).toBe(false);
  });
});
