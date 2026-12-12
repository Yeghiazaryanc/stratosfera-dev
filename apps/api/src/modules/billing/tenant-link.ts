import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { PaddleTenantLinkSchema, type PaddleTenantLink } from '@stratosfera/shared';

const TENANT_LINK_INFO = 'stratosfera:paddle-tenant-link:v1';

/**
 * Server-signed tenant link for Paddle checkout `customData`. The browser
 * passes it to Paddle.js, so the webhook must not trust a bare `tenantId`:
 * only `{ tenantId, tenantSig }` with a valid HMAC links a new subscription.
 */
export interface TenantLinkSigner {
  sign(tenantId: string): PaddleTenantLink;
  /** Validates the `custom_data` shape and signature; returns the tenant id or null. */
  verify(customData: unknown): string | null;
}

export function deriveTenantLinkKey(accessSecret: Uint8Array | string): Buffer {
  return Buffer.from(hkdfSync('sha256', accessSecret, Buffer.alloc(0), TENANT_LINK_INFO, 32));
}

export function createTenantLinkSigner(key: Buffer): TenantLinkSigner {
  const mac = (tenantId: string): Buffer =>
    createHmac('sha256', key).update(`tenant:${tenantId}`).digest();
  return {
    sign(tenantId) {
      return { tenantId, tenantSig: mac(tenantId).toString('hex') };
    },
    verify(customData) {
      const parsed = PaddleTenantLinkSchema.safeParse(customData);
      if (!parsed.success) return null;
      const expected = mac(parsed.data.tenantId);
      const provided = Buffer.from(parsed.data.tenantSig, 'hex');
      return timingSafeEqual(expected, provided) ? parsed.data.tenantId : null;
    },
  };
}
