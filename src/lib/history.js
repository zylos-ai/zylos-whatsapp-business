import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const HISTORY_DIR = path.join(DATA_DIR, 'history');
export const HISTORY_PATH = path.join(HISTORY_DIR, 'messages.jsonl');

function normalizeWaId(value) {
  return String(value ?? '');
}

function normalizeEntry(entry) {
  const wamid = String(entry?.wamid || '');
  const from = normalizeWaId(entry?.from);
  if (!wamid || !from) return null;
  return {
    direction: entry.direction || 'in',
    wamid,
    wa_id: normalizeWaId(entry.wa_id || from),
    from,
    text: String(entry.text ?? ''),
    ts: String(entry.ts ?? new Date().toISOString())
  };
}

export function createHistoryStore({
  filePath = HISTORY_PATH,
  maxEntriesPerWaId = 100
} = {}) {
  const byWaId = new Map();

  function entriesFor(waId) {
    const key = normalizeWaId(waId);
    if (!byWaId.has(key)) byWaId.set(key, []);
    return byWaId.get(key);
  }

  function addToMemory(entry) {
    const entries = entriesFor(entry.wa_id);
    if (entries.some(existing => existing.wamid === entry.wamid)) return false;
    entries.push(entry);
    if (entries.length > maxEntriesPerWaId) {
      entries.splice(0, entries.length - maxEntriesPerWaId);
    }
    return true;
  }

  function append(entry) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }

  function recordInbound({ wamid, from, text, ts }) {
    const entry = normalizeEntry({ direction: 'in', wamid, wa_id: from, from, text, ts });
    if (!entry) return null;
    if (addToMemory(entry)) append(entry);
    return entry;
  }

  function recordOutgoing({ wamid, wa_id, from = 'bot', text, ts }) {
    const entry = normalizeEntry({ direction: 'out', wamid, wa_id, from, text, ts });
    if (!entry) return null;
    if (addToMemory(entry)) append(entry);
    return entry;
  }

  function getByWamid(wamid, waId) {
    const id = String(wamid || '');
    const key = normalizeWaId(waId);
    if (!id || !key) return null;
    return entriesFor(key).find(entry => entry.wamid === id) || null;
  }

  function recent(waId, { limit = 10, excludeWamid = '' } = {}) {
    const key = normalizeWaId(waId);
    if (!key) return [];
    return entriesFor(key)
      .filter(entry => entry.wamid !== excludeWamid)
      .slice(-Math.max(0, Number(limit) || 0));
  }

  function replay() {
    if (!fs.existsSync(filePath)) return 0;
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    let count = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const entry = normalizeEntry(JSON.parse(line));
        if (entry && addToMemory(entry)) count += 1;
      } catch {
        // Ignore malformed history lines; valid entries remain usable.
      }
    }
    return count;
  }

  function size(waId) {
    if (waId !== undefined) return entriesFor(waId).length;
    let total = 0;
    for (const entries of byWaId.values()) total += entries.length;
    return total;
  }

  return {
    recordInbound,
    recordOutgoing,
    getByWamid,
    recent,
    replay,
    size
  };
}
