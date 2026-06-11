import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHistoryStore } from './history.js';

let tempRoot;
let historyPath;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-history-'));
  historyPath = path.join(tempRoot, 'history.jsonl');
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('history store', () => {
  it('records inbound messages and looks them up by wamid within the same wa_id', () => {
    const history = createHistoryStore({ filePath: historyPath });

    history.recordInbound({
      wamid: 'wamid.1',
      from: '15551234567',
      text: 'hello',
      ts: '1'
    });

    expect(history.getByWamid('wamid.1', '15551234567')).toMatchObject({
      wamid: 'wamid.1',
      from: '15551234567',
      text: 'hello'
    });
    expect(history.getByWamid('wamid.1', '15550000000')).toBeNull();
  });

  it('replays JSONL history and ignores malformed lines', () => {
    fs.writeFileSync(historyPath, [
      JSON.stringify({ direction: 'in', wamid: 'wamid.1', wa_id: '1555', from: '1555', text: 'one', ts: '1' }),
      '{bad json',
      JSON.stringify({ direction: 'in', wamid: 'wamid.2', wa_id: '1555', from: '1555', text: 'two', ts: '2' }),
      ''
    ].join('\n'));

    const history = createHistoryStore({ filePath: historyPath });
    expect(history.replay()).toBe(2);
    expect(history.getByWamid('wamid.2', '1555')?.text).toBe('two');
  });

  it('returns recent context without crossing wa_id boundaries', () => {
    const history = createHistoryStore({ filePath: historyPath });
    history.recordInbound({ wamid: 'wamid.1', from: '1555', text: 'one', ts: '1' });
    history.recordInbound({ wamid: 'wamid.2', from: '1555', text: 'two', ts: '2' });
    history.recordInbound({ wamid: 'wamid.3', from: '1666', text: 'other', ts: '3' });

    expect(history.recent('1555', { limit: 5, excludeWamid: 'wamid.2' }).map(entry => entry.text)).toEqual(['one']);
  });

  it('deduplicates repeated wamids in memory and persistence', () => {
    const history = createHistoryStore({ filePath: historyPath });
    history.recordInbound({ wamid: 'wamid.1', from: '1555', text: 'one', ts: '1' });
    history.recordInbound({ wamid: 'wamid.1', from: '1555', text: 'one again', ts: '2' });

    expect(history.size('1555')).toBe(1);
    expect(fs.readFileSync(historyPath, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('compacts JSONL to bounded in-memory entries after replay', () => {
    fs.writeFileSync(historyPath, [
      JSON.stringify({ direction: 'in', wamid: 'wamid.1', wa_id: '1555', from: '1555', text: 'old', ts: '1' }),
      JSON.stringify({ direction: 'in', wamid: 'wamid.2', wa_id: '1555', from: '1555', text: 'new', ts: '2' }),
      JSON.stringify({ direction: 'in', wamid: 'wamid.3', wa_id: '1666', from: '1666', text: 'other', ts: '3' }),
      '{bad json',
      ''
    ].join('\n'));

    const history = createHistoryStore({ filePath: historyPath, maxEntriesPerWaId: 1, compactMaxBytes: 1 });
    expect(history.replay()).toBe(3);

    const persisted = fs.readFileSync(historyPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(persisted.map(entry => entry.wamid)).toEqual(['wamid.2', 'wamid.3']);
    expect(history.getByWamid('wamid.1', '1555')).toBeNull();
    expect(history.getByWamid('wamid.2', '1555')?.text).toBe('new');
  });

  it('periodically compacts append-only history', () => {
    const history = createHistoryStore({
      filePath: historyPath,
      maxEntriesPerWaId: 1,
      compactEveryAppends: 2,
      compactMaxBytes: 0
    });

    history.recordInbound({ wamid: 'wamid.1', from: '1555', text: 'old', ts: '1' });
    history.recordInbound({ wamid: 'wamid.2', from: '1555', text: 'new', ts: '2' });

    const persisted = fs.readFileSync(historyPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(persisted.map(entry => entry.wamid)).toEqual(['wamid.2']);
  });
});
