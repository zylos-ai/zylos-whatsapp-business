import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const INTERNAL_TOKEN_PATH = path.join(DATA_DIR, '.internal-token');
export const INTERNAL_TOKEN_MODE = 0o600;

export function generateInternalToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function writeInternalToken(token, filePath = INTERNAL_TOKEN_PATH) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${String(token)}\n`, { mode: INTERNAL_TOKEN_MODE });
  fs.chmodSync(filePath, INTERNAL_TOKEN_MODE);
}

export function createInternalToken(filePath = INTERNAL_TOKEN_PATH) {
  const token = generateInternalToken();
  writeInternalToken(token, filePath);
  return token;
}

export function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8');
  const right = Buffer.from(String(b ?? ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function verifyInternalToken(provided, expected) {
  if (!provided || !expected) return false;
  return constantTimeEqual(provided, expected);
}
