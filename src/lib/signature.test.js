import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyHubToken, verifySignature } from './signature.js';

function sign(raw, secret) {
  return `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
}

describe('signature verification', () => {
  it('verifies HMAC-SHA256 over raw body bytes', () => {
    const raw = Buffer.from('{"a": 1, "b":"snowman ☃"}', 'utf8');
    expect(verifySignature(raw, sign(raw, 'secret'), 'secret')).toBe(true);
  });

  it('fails closed for missing and malformed values', () => {
    const raw = Buffer.from('{}');
    expect(verifySignature(raw, '', 'secret')).toBe(false);
    expect(verifySignature(raw, sign(raw, 'secret'), '')).toBe(false);
    expect(verifySignature(raw, 'sha256=abc', 'secret')).toBe(false);
    expect(verifySignature(raw, 'sha1=abc', 'secret')).toBe(false);
    expect(verifySignature(raw, sign(Buffer.from('{"x":1}'), 'secret'), 'secret')).toBe(false);
  });

  it('compares hub verify tokens without throwing on length mismatch', () => {
    expect(verifyHubToken('verify-token', 'verify-token')).toBe(true);
    expect(verifyHubToken('short', 'verify-token')).toBe(false);
    expect(verifyHubToken('', 'verify-token')).toBe(false);
  });

  it('matches verify tokens of differing lengths correctly (no length-based shortcut)', () => {
    // After the timing fix both sides are hashed to a fixed 32-byte digest, so a
    // length difference no longer short-circuits — correctness must still hold.
    expect(verifyHubToken('a', 'a')).toBe(true);
    expect(verifyHubToken('a'.repeat(200), 'a'.repeat(200))).toBe(true);
    expect(verifyHubToken('a'.repeat(199), 'a'.repeat(200))).toBe(false);
    expect(verifyHubToken('correct-horse', 'battery-staple')).toBe(false);
  });
});
