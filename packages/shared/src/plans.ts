import { z } from 'zod';

/**
 * Canonical subscription tiers — the single source of truth for the landing
 * pricing section, the dashboard usage meter and (Phase 3) Paddle billing.
 */
export const PLAN_TIER_IDS = ['STARTER', 'PRO', 'BUSINESS_VIP'] as const;
export const PlanTierSchema = z.enum(PLAN_TIER_IDS);
export type PlanTier = z.infer<typeof PlanTierSchema>;

export type PlanChannel = 'INSTAGRAM' | 'WHATSAPP';

export interface PlanTierSpec {
  id: PlanTier;
  /** Monthly price in whole US dollars. */
  priceUsd: number;
  /** Fair-use AI replies per calendar month. */
  aiRepliesPerMonth: number;
  /** AI voice (TTS) replies per calendar month. */
  voiceRepliesPerMonth: number;
  /** Speech-to-text (customer voice notes) included. */
  speechToTextIncluded: boolean;
  /** Connected Google Calendars; `null` = multiple calendars. */
  calendars: number | null;
  channels: readonly PlanChannel[];
  highlighted: boolean;
}

export const TRIAL_DAYS = 7;

export const PLAN_TIERS: Readonly<Record<PlanTier, PlanTierSpec>> = {
  STARTER: {
    id: 'STARTER',
    priceUsd: 79,
    aiRepliesPerMonth: 1_500,
    voiceRepliesPerMonth: 0,
    speechToTextIncluded: false,
    calendars: 1,
    channels: ['INSTAGRAM'],
    highlighted: false,
  },
  PRO: {
    id: 'PRO',
    priceUsd: 99,
    aiRepliesPerMonth: 4_000,
    voiceRepliesPerMonth: 0,
    speechToTextIncluded: true,
    calendars: 1,
    channels: ['INSTAGRAM', 'WHATSAPP'],
    highlighted: true,
  },
  BUSINESS_VIP: {
    id: 'BUSINESS_VIP',
    priceUsd: 149,
    aiRepliesPerMonth: 15_000,
    voiceRepliesPerMonth: 500,
    speechToTextIncluded: true,
    calendars: null,
    channels: ['INSTAGRAM', 'WHATSAPP'],
    highlighted: false,
  },
};

/** Ordered for display (cheapest → most capable). */
export const PLAN_TIER_LIST: readonly PlanTierSpec[] = PLAN_TIER_IDS.map((id) => PLAN_TIERS[id]);

/**
 * Tier reported for workspaces that have no paid subscription yet. The 7-day
 * trial showcases the Pro experience until billing (Phase 3) stores a real tier.
 */
export const TRIAL_PLAN_TIER: PlanTier = 'PRO';
