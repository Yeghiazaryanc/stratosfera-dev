import express, { type Router } from 'express';
import type { Logger } from '../../lib/logger';
import { needsRedelivery, type PaddleWebhookIngestor } from './paddle-webhook';

/**
 * Mounted at `/api/v1/webhooks/paddle` BEFORE `express.json()`: the raw bytes
 * are needed for the `Paddle-Signature` HMAC. Responses never include stack
 * traces or internal errors; 5xx makes Paddle retry (idempotent by event id).
 */
export function createPaddleWebhookRouter(deps: {
  ingestor: PaddleWebhookIngestor;
  logger: Logger;
}): Router {
  const router = express.Router();

  router.post('/', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const raw: unknown = req.body;
    if (!Buffer.isBuffer(raw)) {
      res.status(415).type('text/plain').send('Unsupported Media Type');
      return;
    }
    try {
      const result = await deps.ingestor.ingest(
        raw,
        req.get('paddle-signature'),
        req.correlationId,
      );
      if (result.status === 'unauthorized') {
        res.status(401).type('text/plain').send('Unauthorized');
        return;
      }
      if (needsRedelivery(result)) {
        res.status(500).type('text/plain').send('Temporarily unavailable');
        return;
      }
      res.status(200).json({ received: true });
    } catch (err: unknown) {
      deps.logger.error({ err, correlationId: req.correlationId }, 'paddle webhook failed');
      res.status(500).type('text/plain').send('Temporarily unavailable');
    }
  });

  return router;
}
