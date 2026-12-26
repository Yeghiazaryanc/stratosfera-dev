import { describe, expect, it } from 'vitest';
import { EMPTY_DRAFT, type ReplyDrafts, settled, typed, updateDraft } from '../reply-drafts';

const attempt = { body: 'Hello', key: 'web:1' };
const failed = { kind: 'failed', error: new Error('offline') } as const;
const none: ReplyDrafts = new Map();

describe('reply drafts', () => {
  it('settles the conversation the send started in, not the open one', () => {
    let drafts = updateDraft(none, 'a', { text: 'Hello', attempt, sending: true });
    drafts = updateDraft(drafts, 'b', { text: 'Half a sent' });
    const other = drafts.get('b');
    drafts = updateDraft(drafts, 'a', settled(true));
    expect([...drafts]).toEqual([['b', other]]);
  });

  it('keeps the text and the key after an error', () => {
    const drafts = updateDraft(
      updateDraft(none, 'a', { text: 'Hello', attempt, sending: true }),
      'a',
      { sending: false, notice: failed },
    );
    expect(drafts.get('a')).toEqual({ text: 'Hello', attempt, sending: false, notice: failed });
  });

  it('removes an entry once nothing is left to remember', () => {
    const drafts = updateDraft(none, 'a', { text: 'Hi' });
    expect(updateDraft(drafts, 'a', { text: '' }).size).toBe(0);
    expect(updateDraft(none, 'a', {}).size).toBe(0);
    // An unfinished send still needs its key, even with the text deleted.
    const unfinished = updateDraft(none, 'a', { text: 'Hello', attempt });
    expect(updateDraft(unfinished, 'a', { text: '' }).get('a')?.attempt).toBe(attempt);
  });

  it('an unknown delivery clears the draft but leaves the notice until the next send', () => {
    const draft = updateDraft(none, 'a', settled(false)).get('a') ?? EMPTY_DRAFT;
    expect(draft).toEqual({ ...EMPTY_DRAFT, notice: { kind: 'unconfirmed' } });
    expect(typed(draft, 'N')).toEqual({ text: 'N' });
    expect(typed({ ...EMPTY_DRAFT, notice: failed }, 'N')).toEqual({ text: 'N', notice: null });
  });

  it('does not change the previous map', () => {
    updateDraft(none, 'a', { text: 'Hi' });
    expect(none.size).toBe(0);
  });
});
