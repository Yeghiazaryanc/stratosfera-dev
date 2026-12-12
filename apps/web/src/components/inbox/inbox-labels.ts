import type { HandoffReason, InboxContact, MetaChannelType } from '@stratosfera/shared';
import type { Dictionary } from '@/lib/i18n/dictionaries';

export function handoffReasonLabel(t: Dictionary, reason: HandoffReason | null): string {
  switch (reason) {
    case 'manual_takeover':
      return t.inbox.reasonManual;
    case 'coexistence_phone_reply':
      return t.inbox.reasonCoexistence;
    case 'ai_escalation':
      return t.inbox.reasonEscalation;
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

/** Today → time; this year → day + month; otherwise a short date. */
export function formatListTime(iso: string, intl: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) {
    return new Intl.DateTimeFormat(intl, { hour: '2-digit', minute: '2-digit' }).format(date);
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(
    intl,
    sameYear ? { day: 'numeric', month: 'short' } : { dateStyle: 'short' },
  ).format(date);
}
