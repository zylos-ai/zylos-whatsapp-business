import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  extensionForMime,
  cleanupInboundMedia,
  isMediaTooLarge,
  outboundMediaFile,
  saveInboundMedia,
  mimeTypeForPath
} from './media.js';

let tempRoot;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-media-'));
});

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

describe('media helpers', () => {
  it('maps MIME types to extensions with bin fallback', () => {
    expect(extensionForMime('image/jpeg')).toBe('.jpg');
    expect(extensionForMime('application/pdf')).toBe('.pdf');
    expect(extensionForMime('weird/type')).toBe('.bin');
    expect(mimeTypeForPath('/tmp/file.pdf', 'document')).toBe('application/pdf');
    expect(mimeTypeForPath('/tmp/file.unknown', 'image')).toBe('image/jpeg');
  });

  it('saves inbound media under media-id path with 0600 mode', () => {
    const saved = saveInboundMedia('../media:1', 'image/png', Buffer.from('abc'), {
      mediaDir: tempRoot
    });

    expect(saved).toBe(path.join(tempRoot, 'media_1.png'));
    expect(fs.readFileSync(saved, 'utf8')).toBe('abc');
    expect(modeOf(saved)).toBe(0o600);
    expect(modeOf(tempRoot)).toBe(0o700);
  });

  it('cleans inbound media by age and total byte quota', () => {
    const now = Date.now();
    const oldPath = path.join(tempRoot, 'old.bin');
    const newerPath = path.join(tempRoot, 'newer.bin');
    const newestPath = path.join(tempRoot, 'newest.bin');
    fs.writeFileSync(oldPath, Buffer.alloc(4));
    fs.writeFileSync(newerPath, Buffer.alloc(4));
    fs.writeFileSync(newestPath, Buffer.alloc(4));
    fs.utimesSync(oldPath, new Date(now - 10_000), new Date(now - 10_000));
    fs.utimesSync(newerPath, new Date(now - 2_000), new Date(now - 2_000));
    fs.utimesSync(newestPath, new Date(now - 1_000), new Date(now - 1_000));

    const result = cleanupInboundMedia({
      mediaDir: tempRoot,
      maxAgeMs: 5_000,
      maxTotalBytes: 4,
      now: () => now
    });

    expect(result.removed).toBe(2);
    expect(fs.existsSync(oldPath)).toBe(false);
    expect(fs.existsSync(newerPath)).toBe(false);
    expect(fs.existsSync(newestPath)).toBe(true);
  });

  it('enforces media size caps and outbound file basename', () => {
    expect(isMediaTooLarge('image', 5 * 1024 * 1024 + 1)).toBe(true);
    const filePath = path.join(tempRoot, 'safe.pdf');
    fs.writeFileSync(filePath, 'abc');

    expect(outboundMediaFile(filePath, 'document')).toMatchObject({
      path: filePath,
      filename: 'safe.pdf',
      size: 3
    });
  });

  it('rejects oversized outbound media before upload', () => {
    const filePath = path.join(tempRoot, 'large.jpg');
    fs.writeFileSync(filePath, Buffer.alloc(5 * 1024 * 1024 + 1));

    expect(() => outboundMediaFile(filePath, 'image')).toThrow('media_too_large');
  });
});
