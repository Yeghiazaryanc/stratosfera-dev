import { AppError } from '@stratosfera/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { KeyedGate } from '../lib/keyed-gate';
import { getAuth } from '../modules/auth/auth-context';

export const TENANT_SLOT_RETRY_AFTER_SEC = 5;

interface Slot {
  release: () => void;
  started: boolean;
  closed: boolean;
}

export interface TenantSlot {
  /** Takes the slot; place it before the upload is read into memory. */
  acquire: RequestHandler;
  /**
   * Runs the handler and frees the slot when it really ends. A client that
   * disconnects does not free it, or aborting and resending would bypass the cap.
   */
  run: (
    handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
  ) => RequestHandler;
}

/** Per-tenant concurrency cap for a route (behind `requireAuth`): 429 when it is full. */
export function tenantSlot(gate: KeyedGate): TenantSlot {
  const slots = new WeakMap<Request, Slot>();
  return {
    acquire: (req, res, next) => {
      // The client left during an earlier check: 'close' has already fired, so
      // nothing would ever free the slot.
      if (res.closed) return;
      const release = gate.tryAcquire(getAuth(req).tenantId);
      if (release === null) {
        res.setHeader('Retry-After', String(TENANT_SLOT_RETRY_AFTER_SEC));
        throw new AppError(
          'RATE_LIMITED',
          'Your workspace is already processing several files. Please try again in a few seconds.',
        );
      }
      const slot: Slot = { release, started: false, closed: false };
      slots.set(req, slot);
      // Upload rejected or aborted: the handler never runs, so free the slot here.
      res.once('close', () => {
        slot.closed = true;
        if (!slot.started) release();
      });
      next();
    },
    run: (handler) => async (req, res, next) => {
      const slot = slots.get(req);
      if (slot === undefined) throw new Error('tenantSlot.run needs tenantSlot.acquire first');
      // The client left before the work began and the slot is gone: nothing to do.
      if (slot.closed) return;
      slot.started = true;
      try {
        await handler(req, res, next);
      } finally {
        slot.release();
      }
    },
  };
}
