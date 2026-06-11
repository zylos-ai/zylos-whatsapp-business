import crypto from 'node:crypto';

const SIGNATURE_PREFIX = 'sha256=';

function constantTimeStringEqual(a, b) {
  // Hash both sides to a fixed-length digest before comparing. A direct
  // length-check + timingSafeEqual on the raw strings returns early when the
  // lengths differ, leaking the expected value's length via timing — relevant
  // for the variable-length verify_token in the GET webhook handshake. SHA-256
  // digests are always 32 bytes and equal iff the inputs are equal.
  const left = crypto.createHash('sha256').update(String(a ?? ''), 'utf8').digest();
  const right = crypto.createHash('sha256').update(String(b ?? ''), 'utf8').digest();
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
