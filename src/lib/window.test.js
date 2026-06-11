import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWindowStore, WINDOW_MS } from './window.js';

let tempRoot;
let filePath;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-window-'));
  filePath = path.join(tempRoot, 'window-state.json');
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function modeOf(onePath) {
  return fs.statSync(onePath).mode & 0o777;
}

describe('window store', () => {
  it('records inbound timestamps, persists 0600, and checks the 24h window', () => {
    const now = 200_000_000;
    const store = createWindowStore({ filePath, now: () => now });

    expect(store.isWithinWindow('1555', now)).toBe(false);
    store.recordInbound('1555', now - 1000);

    expect(store.isWithinWindow('1555', now)).toBe(true);
    expect(store.isWithinWindow('1555', now + WINDOW_MS + 1)).toBe(false);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({ 1555: now - 1000 });
    expect(modeOf(filePath)).toBe(0o600);
  });

  it('loads persisted entries, prunes expired entries, and rewrites the file', () => {
    const now = 200_000_000;
    fs.writeFileSync(filePath, JSON.stringify({
      fresh: now - 1000,
      old: now - WINDOW_MS - 1
    }));

    const store = createWindowStore({ filePath, now: () => now });

    expect(store.load()).toBe(1);
    expect(store.isWithinWindow('fresh', now)).toBe(true);
    expect(store.isWithinWindow('old', now)).toBe(false);
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({ fresh: now - 1000 });
  });

  it('treats malformed persisted state as empty', () => {
    fs.writeFileSync(filePath, '{bad json');
    const store = createWindowStore({ filePath });

    expect(store.load()).toBe(0);
    expect(store.size()).toBe(0);
  });

  it('debounces persistence and flushes pending state on demand', async () => {
    const now = 200_000_000;
    const store = createWindowStore({ filePath, now: () => now, persistDebounceMs: 10_000 });

    store.recordInbound('1555', now - 1000);
    expect(fs.existsSync(filePath)).toBe(false);

    store.flush();
    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({ 1555: now - 1000 });
  });
});
