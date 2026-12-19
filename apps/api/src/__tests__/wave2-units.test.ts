import { describe, expect, it } from 'vitest';
import { createLogger } from '../lib/logger';
import { STAFF_REPLY_MARKER, toHistory } from '../modules/conversation/ai-turn-engine';
import {
  isPauseExpired,
  onHumanReply,
  onPermanentHandover,
  onResume,
  pauseKindOf,
} from '../modules/inbox/ai-pause';
import { aiResumeJobId } from '../modules/inbox/ai-resume-queue';
import { calendarDisconnectedEmail, weeklyWinEmail } from '../modules/notifications/email-messages';
import {
  type EmailFetchFn,
  MockEmailProvider,
  ResendEmailProvider,
} from '../modules/notifications/email-provider';
import { weeklyWinJobId } from '../modules/weekly-win/weekly-win-queue';

const NOW = new Date('2026-12-18T10:00:00.000Z');
const min = (n: number): Date => new Date(NOW.getTime() + n * 60_000);

describe('ai-pause state machine', () => {
  it('AI → timed pause on an Inbox reply (human_reply_pause)', () => {
    const t = onHumanReply(
      { mode: 'AI', aiPausedUntil: null },
      { now: NOW, minutes: 30, source: 'inbox_reply', takeoverAt: null },
    );
    expect(t).toEqual({
      kind: 'paused',
      until: min(30),
      update: {
        mode: 'HUMAN',
        aiPausedUntil: min(30),
        handoffReason: 'human_reply_pause',
        humanTakeoverAt: NOW,
      },
    });
  });

  it('AI → timed pause on a WhatsApp Business echo (coexistence_phone_reply)', () => {
    const t = onHumanReply(
      { mode: 'AI', aiPausedUntil: null },
      { now: NOW, minutes: 45, source: 'coexistence_echo', takeoverAt: null },
    );
    expect(t.kind).toBe('paused');
    if (t.kind === 'unchanged') throw new Error('unreachable');
    expect(t.update.handoffReason).toBe('coexistence_phone_reply');
    expect(t.until).toEqual(min(45));
  });

  it('extends a timed pause and keeps the original takeover time', () => {
    const started = min(-10);
    const t = onHumanReply(
      { mode: 'HUMAN', aiPausedUntil: min(20) },
      { now: NOW, minutes: 30, source: 'inbox_reply', takeoverAt: started },
    );
    expect(t.kind).toBe('extended');
    if (t.kind === 'unchanged') throw new Error('unreachable');
    expect(t.until).toEqual(min(30));
    expect(t.update.humanTakeoverAt).toEqual(started);
  });

  it('never shortens a longer timed pause', () => {
    const t = onHumanReply(
      { mode: 'HUMAN', aiPausedUntil: min(55) },
      { now: NOW, minutes: 30, source: 'inbox_reply', takeoverAt: NOW },
    );
    if (t.kind === 'unchanged') throw new Error('unreachable');
    expect(t.until).toEqual(min(55));
  });

  it('never downgrades a permanent handover', () => {
    for (const source of ['inbox_reply', 'coexistence_echo'] as const) {
      expect(
        onHumanReply(
          { mode: 'HUMAN', aiPausedUntil: null },
          { now: NOW, minutes: 30, source, takeoverAt: NOW },
        ),
      ).toEqual({ kind: 'unchanged' });
    }
  });

  it('upgrades to permanent and resumes by clearing every field', () => {
    expect(onPermanentHandover('manual_takeover', NOW)).toEqual({
      mode: 'HUMAN',
      aiPausedUntil: null,
      handoffReason: 'manual_takeover',
      humanTakeoverAt: NOW,
    });
    expect(onResume()).toEqual({
      mode: 'AI',
      aiPausedUntil: null,
      handoffReason: null,
      humanTakeoverAt: null,
    });
  });

  it('classifies pause kinds and expiry', () => {
    expect(pauseKindOf({ mode: 'AI', aiPausedUntil: null })).toBeNull();
    expect(pauseKindOf({ mode: 'HUMAN', aiPausedUntil: null })).toBe('permanent');
    expect(pauseKindOf({ mode: 'HUMAN', aiPausedUntil: min(5) })).toBe('timed');
    expect(isPauseExpired({ mode: 'HUMAN', aiPausedUntil: min(-1) }, NOW)).toBe(true);
    expect(isPauseExpired({ mode: 'HUMAN', aiPausedUntil: NOW }, NOW)).toBe(true);
    expect(isPauseExpired({ mode: 'HUMAN', aiPausedUntil: min(1) }, NOW)).toBe(false);
    expect(isPauseExpired({ mode: 'HUMAN', aiPausedUntil: null }, NOW)).toBe(false);
    expect(isPauseExpired({ mode: 'AI', aiPausedUntil: null }, NOW)).toBe(false);
  });
});

describe('deterministic BullMQ job ids', () => {
  it('contain no ":" (BullMQ rejects it in custom ids)', () => {
    const id = '7d0a3c4e-2b1f-4c5d-8e9f-0a1b2c3d4e5f';
    expect(aiResumeJobId(id)).toBe(`ai-resume-${id}`);
    expect(weeklyWinJobId(id, '2026-W51')).toBe(`weekly-win-${id}-2026-W51`);
    expect(aiResumeJobId(id)).not.toContain(':');
    expect(weeklyWinJobId(id, '2026-W51')).not.toContain(':');
  });
});

describe('toHistory staff attribution', () => {
  it('marks AGENT turns as staff replies and leaves AI / customer turns untouched', () => {
    expect(
      toHistory([
        { senderType: 'CUSTOMER', body: 'Can I come at 5?' },
        { senderType: 'AGENT', body: 'Yes, Anna will take you at 5 with a 10% discount.' },
        { senderType: 'AI', body: 'See you soon!' },
        { senderType: 'SYSTEM', body: 'ignored' },
      ]),
    ).toEqual([
      { role: 'user', content: 'Can I come at 5?' },
      {
        role: 'assistant',
        content: `${STAFF_REPLY_MARKER} Yes, Anna will take you at 5 with a 10% discount.`,
      },
      { role: 'assistant', content: 'See you soon!' },
    ]);
  });
});

describe('Wave 2 emails', () => {
  const base = {
    businessName: 'Salon Aria',
    aiCustomers: 7,
    upcomingBookings: 12,
    calendarUrl: 'https://app.example/bookings',
    settingsUrl: 'https://app.example/settings',
  };

  it('weekly win HY contains the approved copy verbatim', () => {
    const email = weeklyWinEmail('hy', base);
    expect(email.text).toContain(
      'Այս շաբաթ բոտը Ձեզ բերել է 7 հաճախորդ։ Հաջորդ շաբաթ ունեք 12 գրանցում. եթե առաջիկա օրերին տոն է կամ չեք աշխատում, նշեք CLOSED Ձեր օրացույցում',
    );
    expect(email.text).toContain(base.settingsUrl);
    expect(email.subject).toContain('Salon Aria');
  });

  it('weekly win EN carries both numbers and the opt-out link', () => {
    const email = weeklyWinEmail('en', { ...base, aiCustomers: 0, upcomingBookings: 3 });
    expect(email.text).toContain('brought you 0 customers');
    expect(email.text).toContain('3 bookings');
    expect(email.text).toContain('CLOSED');
    expect(email.text).toContain(base.settingsUrl);
  });

  it('calendar alert distinguishes REVOKED from TOKEN_EXPIRED and links reconnect', () => {
    const input = { businessName: 'Salon Aria', reconnectUrl: 'https://app.example/bookings' };
    const revoked = calendarDisconnectedEmail('en', { ...input, reason: 'REVOKED' });
    const expired = calendarDisconnectedEmail('en', { ...input, reason: 'TOKEN_EXPIRED' });
    expect(revoked.text).toContain('revoked');
    expect(expired.text).toContain('expired');
    expect(revoked.text).toContain(input.reconnectUrl);
    const hy = calendarDisconnectedEmail('hy', { ...input, reason: 'REVOKED' });
    expect(hy.text).toContain('չեղարկվել');
    expect(hy.text).toContain(input.reconnectUrl);
  });
});

describe('email idempotency keys', () => {
  it('Resend sends the Idempotency-Key header only when one is given', async () => {
    const headers: Record<string, string>[] = [];
    const fetchFn: EmailFetchFn = (_url, init) => {
      headers.push(init.headers);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ id: 're_1' }),
      });
    };
    const provider = new ResendEmailProvider({
      apiKey: 'k',
      from: 'x@y.z',
      logger: createLogger({ level: 'silent' }),
      fetchFn,
    });
    await provider.send({
      to: 'a@b.c',
      subject: 's',
      text: 't',
      idempotencyKey: 'weekly-win-k-u1',
    });
    await provider.send({ to: 'a@b.c', subject: 's', text: 't' });
    expect(headers[0]?.['Idempotency-Key']).toBe('weekly-win-k-u1');
    expect(headers[1]?.['Idempotency-Key']).toBeUndefined();
  });

  it('mock replays a repeated key, while distinct per-recipient keys all deliver', async () => {
    const mock = new MockEmailProvider();
    const first = await mock.send({ to: 'a@b.c', subject: 's', text: 't', idempotencyKey: 'k-u1' });
    const replay = await mock.send({
      to: 'a@b.c',
      subject: 's',
      text: 't',
      idempotencyKey: 'k-u1',
    });
    await mock.send({ to: 'd@b.c', subject: 's', text: 't', idempotencyKey: 'k-u2' });
    expect(replay.id).toBe(first.id);
    expect(mock.deliveries.map((d) => d.to)).toEqual(['a@b.c', 'd@b.c']);
  });
});
