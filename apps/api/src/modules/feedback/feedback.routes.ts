import { ALL_ROLES, FeedbackRequestSchema, type FeedbackResponse } from '@stratosfera/shared';
import { type RequestHandler, Router } from 'express';
import type { RateLimitRule, RateLimiter } from '../../lib/rate-limiter';
import { requireRole } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getAuth } from '../auth/auth-context';
import type { FeedbackService } from './feedback.service';

export function createFeedbackRouter(deps: {
  authenticate: RequestHandler;
  feedbackService: FeedbackService;
  rateLimiter: RateLimiter;
  feedbackRateLimit: RateLimitRule;
}): Router {
  const router = Router();
  router.use(deps.authenticate);

  // Validate first: rejected input does not consume the user's hourly budget.
  const validate: RequestHandler = (req, _res, next) => {
    req.body = FeedbackRequestSchema.parse(req.body);
    next();
  };
  const limiter = rateLimit({
    limiter: deps.rateLimiter,
    name: 'feedback',
    rule: deps.feedbackRateLimit,
    key: (req) => getAuth(req).userId,
  });

  router.post('/', requireRole(...ALL_ROLES), validate, limiter, async (req, res) => {
    const body = FeedbackRequestSchema.parse(req.body);
    await deps.feedbackService.submit(getAuth(req), body, req.correlationId);
    const response: FeedbackResponse = { ok: true };
    res.status(201).json(response);
  });

  return router;
}
