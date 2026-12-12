import express, { type Router } from 'express';
import { z } from 'zod';
import type { Logger } from '../../lib/logger';
import type { MetaWebhookIngestor } from './meta-webhook';
import { safeEqualString } from './meta-signature';

const VerifyQuerySchema = z.object({
  'hub.mode': z.literal('subscribe'),
  'hub.verify_token': z.string().min(1).max(512),
  'hub.challenge': z.string().min(1).max(512),
});

/**
 * Mounted at `/api/v1/webhooks/meta` BEFORE `express.json()`: this router
 * parses its own body with `express.raw`, so HMAC verification sees the exact
 * bytes Meta signed. Responses never include stack traces or internal errors.
 */
export function createMetaWebhookRouter(deps: {
  verifyToken: string;
  ingestor: MetaWebhookIngestor;
  logger: Logger;
}): Router {
  const router = express.Router();

  router.get('/', (req, res) => {
    const parsed = VerifyQuerySchema.safeParse(req.query);
    if (!parsed.success || !safeEqualString(parsed.data['hub.verify_token'], deps.verifyToken)) {
      res.status(403).type('text/plain').send('Forbidden');
      return;
    }
    res.status(200).type('text/plain').send(parsed.data['hub.challenge']);
  });

  router.post('/', express.raw({ type: 'application/json', limit: '2mb' }), async (req, res) => {
    const raw: unknown = req.body;
    if (!Buffer.isBuffer(raw)) {
      res.status(415).type('text/plain').send('Unsupported Media Type');
      return;
    }
    try {
      const result = await deps.ingestor.ingest(
        raw,
        req.get('x-hub-signature-256'),
        req.correlationId,
      );
      if (result.status === 'unauthorized') {
        res.status(401).type('text/plain').send('Unauthorized');
        return;
      }
      // Invalid JSON with a valid signature is not retried by answering 200.
      res.status(200).type('text/plain').send('EVENT_RECEIVED');
    } catch (err: unknown) {
      deps.logger.error({ err, correlationId: req.correlationId }, 'meta webhook enqueue failed');
      res.status(500).type('text/plain').send('Temporarily unavailable');
    }
  });

  return router;
}
