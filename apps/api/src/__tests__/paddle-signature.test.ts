import { describe, expect, it } from 'vitest';
import {
  PADDLE_SIGNATURE_TOLERANCE_SEC,
  resolvePaddleWebhookSecret,
  signPaddlePayload,
  verifyPaddleSignature,
} from '../modules/billing/paddle-signature';
import { createTenantLinkSigner, deriveTenantLinkKey } from '../modules/billing/tenant-link';

const SECRET = 'pdl_ntfset_test_secret_0123456789';
const NOW_MS = Date.UTC(2026, 11, 12, 10, 0, 0);
const NOW_SEC = NOW_MS / 1000;
const body = Buffer.from(
  JSON.stringify({ event_id: 'evt_01', event_type: 'subscription.activated', data: {} }),
);

describe('Paddle-Signature verification', () => {
  it('accepts a valid ts=…;h1=… signature over the raw bytes', () => {
    const header = signPaddlePayload(body, SECRET, NOW_SEC);
    expect(header).toMatch(/^ts=\d+;h1=[0-9a-f]{64}$/u);
    expect(verifyPaddleSignature(body, header, SECRET, NOW_MS)).toEqual({ ok: true });
  });

  it('accepts any matching h1 during secret rotation', () => {
    const valid = signPaddlePayload(body, SECRET, NOW_SEC);
    const stale = signPaddlePayload(body, 'old-secret', NOW_SEC).split(';')[1] ?? '';
    const header = `${valid};${stale}`;
    expect(verifyPaddleSignature(body, header, SECRET, NOW_MS)).toEqual({ ok: true });
  });

  it('fails closed on a tampered body', () => {
    const header = signPaddlePayload(body, SECRET, NOW_SEC);
    const tampered = Buffer.from(body.toString().replace('activated', 'canceled'));
    expect(verifyPaddleSignature(tampered, header, SECRET, NOW_MS)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('fails closed with the wrong secret', () => {
    const header = signPaddlePayload(body, 'another-secret', NOW_SEC);
    expect(verifyPaddleSignature(body, header, SECRET, NOW_MS)).toMatchObject({ ok: false });
  });

  it('fails closed on a missing or malformed header', () => {
    for (const header of [undefined, '', '   ']) {
      expect(verifyPaddleSignature(body, header, SECRET, NOW_MS)).toEqual({
        ok: false,
        reason: 'missing',
      });
    }
    const h1 = 'a'.repeat(64);
    for (const header of [
      `h1=${h1}`, // no ts
      `ts=${String(NOW_SEC)}`, // no h1
      `ts=abc;h1=${h1}`,
      `ts=${String(NOW_SEC)};h1=xyz`,
      `ts=${String(NOW_SEC)};ts=${String(NOW_SEC)};h1=${h1}`,
      'garbage',
    ]) {
      expect(verifyPaddleSignature(body, header, SECRET, NOW_MS)).toEqual({
        ok: false,
        reason: 'malformed',
      });
    }
  });

  it('rejects stale and future timestamps outside the 5-minute window', () => {
    const old = signPaddlePayload(body, SECRET, NOW_SEC - PADDLE_SIGNATURE_TOLERANCE_SEC - 1);
    const future = signPaddlePayload(body, SECRET, NOW_SEC + PADDLE_SIGNATURE_TOLERANCE_SEC + 1);
    const edge = signPaddlePayload(body, SECRET, NOW_SEC - PADDLE_SIGNATURE_TOLERANCE_SEC);
    expect(verifyPaddleSignature(body, old, SECRET, NOW_MS)).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(verifyPaddleSignature(body, future, SECRET, NOW_MS)).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(verifyPaddleSignature(body, edge, SECRET, NOW_MS)).toEqual({ ok: true });
  });

  it('derives a deterministic mock secret (never empty) when no webhook secret is configured', () => {
    const jwt = 'j'.repeat(40);
    const a = resolvePaddleWebhookSecret({ JWT_ACCESS_SECRET: jwt });
    expect(a).toMatch(/^[0-9a-f]{64}$/u);
    expect(resolvePaddleWebhookSecret({ JWT_ACCESS_SECRET: jwt })).toBe(a);
    expect(resolvePaddleWebhookSecret({ JWT_ACCESS_SECRET: 'k'.repeat(40) })).not.toBe(a);
    expect(
      resolvePaddleWebhookSecret({ JWT_ACCESS_SECRET: jwt, PADDLE_WEBHOOK_SECRET: SECRET }),
    ).toBe(SECRET);
  });
});

describe('signed tenant link (checkout customData)', () => {
  const signer = createTenantLinkSigner(deriveTenantLinkKey('s'.repeat(40)));
  const tenantId = '7b0c2f7e-2a7e-4f43-8a8c-0f5f1f8a4b11';

  it('verifies its own link and returns the tenant id', () => {
    const link = signer.sign(tenantId);
    expect(link.tenantSig).toMatch(/^[0-9a-f]{64}$/u);
    expect(signer.verify(link)).toBe(tenantId);
  });

  it('rejects a bare / forged / re-targeted tenantId', () => {
    const link = signer.sign(tenantId);
    const otherTenant = '0f1e2d3c-4b5a-4968-8776-655443322110';
    expect(signer.verify({ tenantId })).toBeNull();
    expect(signer.verify({ tenantId: otherTenant, tenantSig: link.tenantSig })).toBeNull();
    expect(signer.verify({ tenantId, tenantSig: 'f'.repeat(64) })).toBeNull();
    expect(signer.verify(null)).toBeNull();
    const foreign = createTenantLinkSigner(deriveTenantLinkKey('t'.repeat(40)));
    expect(signer.verify(foreign.sign(tenantId))).toBeNull();
  });
});
