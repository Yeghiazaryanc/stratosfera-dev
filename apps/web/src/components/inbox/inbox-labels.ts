import type { HandoffReason, InboxContact, MetaChannelType } from '@stratosfera/shared';
import type { ActiveLocale } from '@/lib/i18n/config';
import { formatDayMonth, formatShortDate, formatTime } from '@/lib/i18n/date-format';
import type { Dictionary } from '@/lib/i18n/dictionaries';

export function handoffReasonLabel(t: Dictionary, reason: HandoffReason | null): string {
  switch (reason) {
    case 'manual_takeover':
      return t.inbox.reasonManual;
    case 'coexistence_phone_reply':
      return t.inbox.reasonCoexistence;
    case 'ai_escalation':
      return t.inbox.reasonEscalation;
    case 'human_reply_pause':
      return t.inbox.reasonHumanReply;
    case null:
      return t.inbox.humanActive;
  }
}

export function channelLabel(t: Dictionary, channel: MetaChannelType): string {
  return channel === 'WHATSAPP' ? t.nav.whatsapp : t.nav.instagram;
}

export function contactName(t: Dictionary, contact: InboxContact): string {
  return contact.displayName ?? contact.phone ?? contact.email ?? t.inbox.unknownContact;
}

/** One or two letters for the avatar (grapheme-safe for Armenian / emoji). */
export function contactInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/u)
    .filter((p) => p !== '');
  const letters = parts.slice(0, 2).map((p) => Array.from(p)[0] ?? '');
  return letters.join('').toUpperCase() || '?';
}

/** Today → time; this year → day + month; otherwise a short date (viewer's zone). */
export function formatListTime(iso: string, locale: ActiveLocale, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (date.toDateString() === now.toDateString()) return formatTime(locale, date);
  return date.getFullYear() === now.getFullYear()
    ? formatDayMonth(locale, date)
    : formatShortDate(locale, date);
}
