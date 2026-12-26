/**
 * OpenAI stand-in for load tests (`docker-compose.loadtest.yml`): no key, no
 * cost, realistic latency. Uses only Node built-ins, so plain `node` runs it.
 * Media requests are answered slowly on purpose: the caller has to keep the
 * file in memory while it waits, which is what the memory test is about.
 */
import { createServer } from 'node:http';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';

const PORT = 8080;
const CHAT_MS = 400;
const MEDIA_MS = 4_000;
const EMBEDDING = Array.from({ length: 1536 }, (_, i) => Math.sin(i + 1) / 28);

function inputCount(body: Buffer): number {
  const parsed: unknown = JSON.parse(body.toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null || !('input' in parsed)) return 1;
  return Array.isArray(parsed.input) ? parsed.input.length : 1;
}

const usage = { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540 };

const server = createServer((req, res) => {
  const json = (value: unknown): void => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(value));
  };
  const answer = async (): Promise<void> => {
    const body = await buffer(req);
    switch (req.url) {
      case '/v1/embeddings':
        await delay(CHAT_MS);
        json({
          object: 'list',
          model: 'text-embedding-3-small',
          data: Array.from({ length: inputCount(body) }, (_, index) => ({
            object: 'embedding',
            index,
            embedding: EMBEDDING,
          })),
          usage,
        });
        return;
      case '/v1/audio/transcriptions':
        await delay(MEDIA_MS);
        json({ text: 'What are your opening hours?', language: 'en', duration: 5 });
        return;
      case '/v1/audio/speech':
        await delay(CHAT_MS);
        res.setHeader('content-type', 'audio/mpeg');
        res.end(Buffer.alloc(256 * 1024, 0xff));
        return;
      case '/v1/chat/completions':
        await delay(body.length > 1024 * 1024 ? MEDIA_MS : CHAT_MS);
        json({
          id: 'stub',
          object: 'chat.completion',
          model: 'gpt-4o-mini',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'We are open every day from 9 to 18.' },
            },
          ],
          usage,
        });
        return;
      default:
        res.statusCode = 404;
        json({ error: { message: 'not stubbed' } });
    }
  };
  answer().catch((err: unknown) => {
    // Usually a caller that was stopped in the middle of its request.
    process.stderr.write(`${err instanceof Error ? err.message : 'unknown error'}\n`);
    res.destroy();
  });
});

server.listen(PORT);
process.once('SIGTERM', () => {
  server.close();
  server.closeAllConnections();
});
