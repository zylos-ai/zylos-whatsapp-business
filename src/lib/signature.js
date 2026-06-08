import crypto from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';

function constantTimeStringEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function verifySignature(rawBodyBuffer, headerValue, appSecret) {
  if (!Buffer.isBuffer(rawBodyBuffer)) return false;
  if (!headerValue || !String(headerValue).startsWith(SIGNATURE_PREFIX)) return false;
  if (!appSecret) return false;

  const signatureHex = String(headerValue).slice(SIGNATURE_PREFIX.length);
  if (!/^[a-f0-9]+$/i.test(signatureHex)) return false;

  const actual = Buffer.from(signatureHex, 'hex');
  if (actual.length !== 32) return false;

  const expected = crypto
    .createHmac('sha256', String(appSecret))
    .update(rawBodyBuffer)
    .digest();

  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function verifyHubToken(provided, expected) {
  if (!provided || !expected) return false;
  return constantTimeStringEqual(provided, expected);
}
