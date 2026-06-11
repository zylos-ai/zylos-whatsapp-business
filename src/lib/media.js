import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const MEDIA_FILE_MODE = 0o600;
export const MEDIA_DIR_MODE = 0o700;
export const DEFAULT_INBOUND_MEDIA_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_INBOUND_MEDIA_MAX_BYTES = 256 * 1024 * 1024;

export const MEDIA_SIZE_LIMITS = {
  image: 5 * 1024 * 1024,
  document: 100 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  video: 16 * 1024 * 1024
};

const MIME_EXTENSIONS = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['application/pdf', '.pdf'],
  ['text/plain', '.txt'],
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['audio/aac', '.aac'],
  ['audio/mpeg', '.mp3'],
  ['audio/ogg', '.ogg'],
  ['audio/opus', '.opus'],
  ['video/mp4', '.mp4'],
  ['video/3gpp', '.3gp']
]);

export function mediaLimit(kind) {
  return MEDIA_SIZE_LIMITS[String(kind)] || 0;
}

export function isMediaTooLarge(kind, size) {
  const limit = mediaLimit(kind);
  return limit > 0 && Number(size || 0) > limit;
}

export function extensionForMime(mimeType) {
  return MIME_EXTENSIONS.get(String(mimeType || '').toLowerCase()) || '.bin';
}

export function mimeTypeForPath(filePath, kind = '') {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  for (const [mimeType, mappedExt] of MIME_EXTENSIONS.entries()) {
    if (mappedExt === ext) return mimeType;
  }
  if (kind === 'image') return 'image/jpeg';
  return 'application/octet-stream';
}

export function sanitizeMediaId(mediaId) {
  return path.basename(String(mediaId || 'media')).replace(/[^A-Za-z0-9_.-]/g, '_') || 'media';
}

export function saveInboundMedia(mediaId, mimeType, buffer, {
  mediaDir = MEDIA_DIR,
  cleanupOptions = {}
} = {}) {
  fs.mkdirSync(mediaDir, { recursive: true, mode: MEDIA_DIR_MODE });
  fs.chmodSync(mediaDir, MEDIA_DIR_MODE);
  const filePath = path.join(mediaDir, `${sanitizeMediaId(mediaId)}${extensionForMime(mimeType)}`);
  fs.writeFileSync(filePath, buffer, { mode: MEDIA_FILE_MODE });
  fs.chmodSync(filePath, MEDIA_FILE_MODE);
  cleanupInboundMedia({ mediaDir, ...cleanupOptions, preserve: new Set([filePath]) });
  return filePath;
}

export function cleanupInboundMedia({
  mediaDir = MEDIA_DIR,
  maxAgeMs = DEFAULT_INBOUND_MEDIA_RETENTION_MS,
  maxTotalBytes = DEFAULT_INBOUND_MEDIA_MAX_BYTES,
  now = () => Date.now(),
  preserve = new Set()
} = {}) {
  if (!fs.existsSync(mediaDir)) return { removed: 0, bytesRemoved: 0, remainingBytes: 0 };
  const preserved = new Set([...preserve].map(filePath => path.resolve(String(filePath))));
  const files = [];
  for (const dirent of fs.readdirSync(mediaDir, { withFileTypes: true })) {
    if (!dirent.isFile()) continue;
    const filePath = path.join(mediaDir, dirent.name);
    const resolved = path.resolve(filePath);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    files.push({ path: filePath, resolved, size: stat.size, mtimeMs: stat.mtimeMs });
  }

  let removed = 0;
  let bytesRemoved = 0;
  const removeFile = (file) => {
    if (preserved.has(file.resolved)) return false;
    try {
      fs.unlinkSync(file.path);
      removed += 1;
      bytesRemoved += file.size;
      return true;
    } catch {
      return false;
    }
  };

  const ageLimit = Math.max(0, Number(maxAgeMs) || 0);
  const currentTime = now();
  const survivors = [];
  for (const file of files) {
    if (ageLimit > 0 && currentTime - file.mtimeMs > ageLimit && removeFile(file)) {
      continue;
    }
    survivors.push(file);
  }

  let remainingBytes = survivors
    .filter(file => !removed || fs.existsSync(file.path))
    .reduce((sum, file) => sum + file.size, 0);
  const byteLimit = Math.max(0, Number(maxTotalBytes) || 0);
  if (byteLimit > 0 && remainingBytes > byteLimit) {
    for (const file of survivors.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (remainingBytes <= byteLimit) break;
      if (removeFile(file)) remainingBytes -= file.size;
    }
  }

  return { removed, bytesRemoved, remainingBytes };
}

export function outboundMediaFile(filePath, kind) {
  const resolved = path.resolve(String(filePath || ''));
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    const err = new Error('media_path_not_file');
    err.code = 'media_path_not_file';
    throw err;
  }
  if (isMediaTooLarge(kind, stat.size)) {
    const err = new Error('media_too_large');
    err.code = 'media_too_large';
    throw err;
  }
  return {
    path: resolved,
    filename: path.basename(resolved),
    buffer: fs.readFileSync(resolved),
    mimeType: mimeTypeForPath(resolved, kind),
    size: stat.size
  };
}
