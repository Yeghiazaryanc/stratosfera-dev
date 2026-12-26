/** One message the agent means to send, with the key the server recognises it by. */
export interface SendAttempt {
  body: string;
  key: string;
}

/**
 * The attempt for `body`. After an error the same text keeps its key, so the
 * server never delivers it twice; changed text is a new message with a new key.
 * The caller drops the attempt once the server has answered with success.
 */
export function nextSendAttempt(
  previous: SendAttempt | null,
  body: string,
  createId: () => string = () => crypto.randomUUID(),
): SendAttempt {
  return previous !== null && previous.body === body
    ? previous
    : { body, key: `web:${createId()}` };
}
