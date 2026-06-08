import { describe, expect, it } from 'vitest';
import { createDeduper } from './dedup.js';

describe('deduper', () => {
  it('marks duplicates until TTL expiry', () => {
    let now = 1000;
    const deduper = createDeduper({ ttlMs: 100, now: () => now });

    expect(deduper.isDuplicate('wamid.1')).toBe(false);
    deduper.markSeen('wamid.1');
    expect(deduper.isDuplicate('wamid.1')).toBe(true);

    now = 1200;
    expect(deduper.isDuplicate('wamid.1')).toBe(false);
  });

  it('sweeps expired entries when threshold is exceeded', () => {
    let now = 1000;
    const deduper = createDeduper({ ttlMs: 100, sweepThreshold: 1, now: () => now });

    deduper.markSeen('old');
    now = 1200;
    deduper.markSeen('new');

    expect(deduper.size()).toBe(1);
    expect(deduper.isDuplicate('new')).toBe(true);
  });
});
