import { SendAgentMessageRequestSchema } from '@stratosfera/shared';
import { describe, expect, it } from 'vitest';
import { nextSendAttempt } from '../agent-send-key';

describe('nextSendAttempt', () => {
  it('keeps the key when the same text is sent again after an error', () => {
    const first = nextSendAttempt(null, 'Hello');
    expect(nextSendAttempt(first, 'Hello')).toBe(first);
  });

  it('creates a new key for changed text and after a success', () => {
    const first = nextSendAttempt(null, 'Hello');
    expect(nextSendAttempt(first, 'Hello!').key).not.toBe(first.key);
    // The composer drops the attempt on success: the same words are a new message.
    expect(nextSendAttempt(null, 'Hello').key).not.toBe(first.key);
  });

  it('creates keys the API accepts', () => {
    const { body, key } = nextSendAttempt(null, 'Hello');
    expect(SendAgentMessageRequestSchema.parse({ body, idempotencyKey: key })).toEqual({
      body,
      idempotencyKey: key,
    });
  });
});
