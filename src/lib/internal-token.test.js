import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { constantTimeEqual, createInternalToken, verifyInternalToken } from './internal-token.js';

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-token-'));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

describe('internal token', () => {
  it('writes a random internal token with 0600 mode', () => {
    const filePath = path.join(tempRoot, '.internal-token');
    const token = createInternalToken(filePath);

    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(fs.readFileSync(filePath, 'utf8').trim()).toBe(token);
    expect(modeOf(filePath)).toBe(0o600);
  });

  it('tightens permissions when overwriting an existing token file', () => {
    const filePath = path.join(tempRoot, '.internal-token');
    fs.writeFileSync(filePath, 'old-token\n', { mode: 0o644 });

    const token = createInternalToken(filePath);

    expect(fs.readFileSync(filePath, 'utf8').trim()).toBe(token);
    expect(modeOf(filePath)).toBe(0o600);
  });

  it('compares tokens without accepting length mismatches', () => {
    expect(verifyInternalToken('abc', 'abc')).toBe(true);
    expect(verifyInternalToken('abc', 'abcd')).toBe(false);
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
  });
});
