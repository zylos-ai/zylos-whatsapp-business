import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const MEDIA_FILE_MODE = 0o600;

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
  mediaDir = MEDIA_DIR
} = {}) {
  fs.mkdirSync(mediaDir, { recursive: true });
  const filePath = path.join(mediaDir, `${sanitizeMediaId(mediaId)}${extensionForMime(mimeType)}`);
  fs.writeFileSync(filePath, buffer, { mode: MEDIA_FILE_MODE });
  fs.chmodSync(filePath, MEDIA_FILE_MODE);
  return filePath;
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
