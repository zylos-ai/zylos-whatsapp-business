import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const HISTORY_DIR = path.join(DATA_DIR, 'history');
export const HISTORY_PATH = path.join(HISTORY_DIR, 'messages.jsonl');
export const HISTORY_FILE_MODE = 0o600;
export const HISTORY_DIR_MODE = 0o700;
export const DEFAULT_HISTORY_MAX_BYTES = 1024 * 1024;
export const DEFAULT_HISTORY_COMPACT_EVERY_APPENDS = 100;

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
  maxEntriesPerWaId = 100,
  compactMaxBytes = DEFAULT_HISTORY_MAX_BYTES,
  compactEveryAppends = DEFAULT_HISTORY_COMPACT_EVERY_APPENDS
} = {}) {
  const byWaId = new Map();
  let appendsSinceCompact = 0;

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

  function ensureHistoryDir() {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: HISTORY_DIR_MODE });
    fs.chmodSync(path.dirname(filePath), HISTORY_DIR_MODE);
  }

  function allEntries() {
    return [...byWaId.values()].flat().sort((a, b) => {
      const left = Number(a.ts);
      const right = Number(b.ts);
      if (Number.isFinite(left) && Number.isFinite(right)) return left - right;
      return String(a.ts).localeCompare(String(b.ts));
    });
  }

  function compact() {
    ensureHistoryDir();
    const tmpPath = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`
    );
    const body = allEntries().map(entry => JSON.stringify(entry)).join('\n');
    fs.writeFileSync(tmpPath, body ? `${body}\n` : '', { mode: HISTORY_FILE_MODE });
    fs.chmodSync(tmpPath, HISTORY_FILE_MODE);
    fs.renameSync(tmpPath, filePath);
    appendsSinceCompact = 0;
    return allEntries().length;
  }

  function maybeCompact() {
    const maxBytes = Math.max(0, Number(compactMaxBytes) || 0);
    const everyAppends = Math.max(0, Number(compactEveryAppends) || 0);
    if (everyAppends > 0 && appendsSinceCompact >= everyAppends) {
      compact();
      return;
    }
    if (maxBytes > 0) {
      try {
        if (fs.statSync(filePath).size > maxBytes) compact();
      } catch {
        // Missing or unreadable files are handled by the next append/replay.
      }
    }
  }

  function append(entry) {
    ensureHistoryDir();
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { mode: HISTORY_FILE_MODE });
    fs.chmodSync(filePath, HISTORY_FILE_MODE);
    appendsSinceCompact += 1;
    maybeCompact();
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

  function replayLineByLine(onLine) {
    if (!fs.existsSync(filePath)) return 0;
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let carry = '';
    let lines = 0;
    try {
      while (true) {
        const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        carry += buffer.toString('utf8', 0, bytesRead);
        let newline = carry.search(/\r?\n/);
        while (newline !== -1) {
          const line = carry.slice(0, newline);
          carry = carry.slice(carry[newline] === '\r' && carry[newline + 1] === '\n' ? newline + 2 : newline + 1);
          onLine(line);
          lines += 1;
          newline = carry.search(/\r?\n/);
        }
      }
      if (carry) {
        onLine(carry);
        lines += 1;
      }
      return lines;
    } finally {
      fs.closeSync(fd);
    }
  }

  function replay() {
    let count = 0;
    const lineCount = replayLineByLine((line) => {
      if (!line.trim()) return;
      try {
        const entry = normalizeEntry(JSON.parse(line));
        if (entry && addToMemory(entry)) count += 1;
      } catch {
        // Ignore malformed history lines; valid entries remain usable.
      }
    });
    const maxBytes = Math.max(0, Number(compactMaxBytes) || 0);
    if (
      lineCount > count ||
      (maxBytes > 0 && fs.existsSync(filePath) && fs.statSync(filePath).size > maxBytes)
    ) {
      compact();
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
    compact,
    replay,
    size
  };
}
