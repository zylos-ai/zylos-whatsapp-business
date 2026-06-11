import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { writeJsonAtomic } from './atomic-write.js';

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const WINDOW_STATE_PATH = path.join(DATA_DIR, 'window-state.json');
export const WINDOW_STATE_MODE = 0o600;

function normalizeWaId(value) {
  return String(value ?? '');
}

function normalizeTimestamp(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return Date.now();
  return numeric;
}

export function createWindowStore({
  filePath = WINDOW_STATE_PATH,
  now = () => Date.now(),
  persistDebounceMs = 0
} = {}) {
  const lastInboundAt = new Map();
  let persistTimer = null;
  let dirty = false;

  function persistNow() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    dirty = false;
    const data = {};
    for (const [waId, tsMs] of lastInboundAt) {
      data[waId] = tsMs;
    }
    writeJsonAtomic(filePath, data, WINDOW_STATE_MODE);
  }

  function schedulePersist() {
    dirty = true;
    const delay = Math.max(0, Number(persistDebounceMs) || 0);
    if (delay === 0) {
      persistNow();
      return;
    }
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (dirty) persistNow();
    }, delay);
    persistTimer.unref?.();
  }

  function prune(currentTime = now()) {
    for (const [waId, tsMs] of lastInboundAt) {
      if (currentTime - tsMs >= WINDOW_MS) {
        lastInboundAt.delete(waId);
      }
    }
  }

  function load(currentTime = now()) {
    lastInboundAt.clear();
    try {
      if (!fs.existsSync(filePath)) return 0;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 0;
      for (const [waId, tsMs] of Object.entries(parsed)) {
        const normalizedWaId = normalizeWaId(waId);
        const normalizedTs = normalizeTimestamp(tsMs);
        if (normalizedWaId && currentTime - normalizedTs < WINDOW_MS) {
          lastInboundAt.set(normalizedWaId, normalizedTs);
        }
      }
      persistNow();
      return lastInboundAt.size;
    } catch {
      lastInboundAt.clear();
      return 0;
    }
  }

  function recordInbound(waId, tsMs = now()) {
    const normalizedWaId = normalizeWaId(waId);
    if (!normalizedWaId) return false;
    lastInboundAt.set(normalizedWaId, normalizeTimestamp(tsMs));
    prune();
    schedulePersist();
    return true;
  }

  function isWithinWindow(waId, currentTime = now()) {
    const normalizedWaId = normalizeWaId(waId);
    if (!normalizedWaId) return false;
    const tsMs = lastInboundAt.get(normalizedWaId);
    if (!tsMs) return false;
    return currentTime - tsMs < WINDOW_MS;
  }

  function size() {
    return lastInboundAt.size;
  }

  function flush() {
    if (dirty || persistTimer) persistNow();
  }

  return {
    load,
    recordInbound,
    isWithinWindow,
    flush,
    size
  };
}
