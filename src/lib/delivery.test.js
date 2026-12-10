import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDeliveryFile } from './delivery.js';

let dir;
const stageId = 'a'.repeat(32);
const staged = name => `/zylos/data/.c4-outbound/${stageId}/${name}`;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'wab-delivery-'));
  vi.stubEnv('ZYLOS_DATA_DIR', dir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('openDeliveryFile', () => {
  it('reads a normalized host path and a mapped staged path', async () => {
    const direct = path.join(dir, 'source.pdf');
    const stageDir = path.join(dir, '.c4-outbound', stageId);
    await mkdir(stageDir, { recursive: true });
    await writeFile(direct, 'direct');
    await writeFile(path.join(stageDir, 'report.pdf'), 'staged');

    for (const [filePath, content] of [[direct, 'direct'], [staged('report.pdf'), 'staged']]) {
      const file = await openDeliveryFile(filePath, 'document');
      try {
        expect(file.mimeType).toBe('application/pdf');
        expect(await file.handle.readFile('utf8')).toBe(content);
      } finally {
        await file.handle.close();
      }
    }
  });

  it('rejects a staged path with a symlink in the ID directory', async () => {
    await mkdir(path.join(dir, '.c4-outbound'));
    await writeFile(path.join(dir, 'report.pdf'), 'outside staging');
    await symlink(dir, path.join(dir, '.c4-outbound', stageId), 'dir');
    await expect(openDeliveryFile(staged('report.pdf'), 'document')).rejects.toThrow();
  });

  it('rejects non-regular files, unsupported images, and oversized files', async () => {
    const gif = path.join(dir, 'animation.gif');
    const document = path.join(dir, 'report.pdf');
    await writeFile(gif, 'GIF89a');
    await writeFile(document, '');
    await truncate(document, 100 * 1024 * 1024 + 1);
    await expect(openDeliveryFile(dir, 'document')).rejects.toThrow('regular file');
    await expect(openDeliveryFile(gif, 'image')).rejects.toThrow('JPEG and PNG');
    await expect(openDeliveryFile(document, 'document')).rejects.toThrow('100 MB');
  });

  it('keeps the original file bytes after probing the image signature', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const image = path.join(dir, 'alias');
    await writeFile(image, png);
    const file = await openDeliveryFile(image, 'image');
    try {
      expect(file.mimeType).toBe('image/png');
      expect(await file.handle.readFile()).toEqual(png);
    } finally {
      await file.handle.close();
    }
  });
});
