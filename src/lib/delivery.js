import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { isMediaTooLarge, mediaLimit, mimeTypeForPath } from './media.js';

const stagePrefix = '/zylos/data/.c4-outbound';
const stagedPath = /^\/zylos\/data\/\.c4-outbound\/[0-9a-f]{32}\/([^/]+)$/;

function isAttachment(item) {
  if (!item || Object.keys(item).length !== 3 || !['image', 'file'].includes(item.kind)
    || typeof item.name !== 'string' || /[/\0\r\n]/.test(item.name)
    || typeof item.path !== 'string' || !path.isAbsolute(item.path) || /[\0\r\n]/.test(item.path)) return false;
  if (item.path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) return false;
  if (item.path === stagePrefix || item.path.startsWith(stagePrefix + '/')) {
    return Boolean(stagedPath.exec(item.path)?.[1] === item.name);
  }
  return item.name !== '' && item.name !== '.' && item.name !== '..';
}

export function readDelivery(packet) {
  const id = packet?.c4_id;
  const validId = (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
    || (typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n);
  if (!validId || packet.version !== 1 || packet.channel !== 'whatsapp-business'
    || typeof packet.endpoint_id !== 'string' || typeof packet.session_group !== 'string'
    || typeof packet.content !== 'string') {
    throw new Error('Invalid C4 delivery packet');
  }
  const hasAttachments = Object.hasOwn(packet, 'attachments');
  if (hasAttachments && (!Array.isArray(packet.attachments) || packet.attachments.length < 1
    || packet.attachments.length > 10 || !packet.attachments.every(isAttachment))) {
    throw new Error('Invalid C4 attachments. Expected 1 to 10 files with normalized absolute paths.');
  }
  if (Object.keys(packet).length !== (hasAttachments ? 7 : 6)) throw new Error('Unexpected C4 delivery packet fields');
  return packet;
}

export async function openDeliveryFile(file, kind) {
  const isStaged = stagedPath.test(file);
  const dataDir = process.env.ZYLOS_DATA_DIR || DATA_DIR;
  const source = isStaged ? path.join(await realpath(dataDir), file.slice('/zylos/data/'.length)) : file;
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Attachment must be a regular file');
    // A staged ID directory must stay under this component's data directory.
    if (isStaged && await realpath(`/proc/self/fd/${handle.fd}`) !== source) {
      throw new Error('Invalid staged attachment location');
    }
    if (isMediaTooLarge(kind, stat.size)) {
      throw new Error(`File exceeds the ${mediaLimit(kind) / (1024 * 1024)} MB ${kind} limit`);
    }
    let mimeType = mimeTypeForPath(source);
    if (kind === 'image') {
      const header = Buffer.alloc(8);
      await handle.read(header, 0, header.length, 0);
      if (header.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) mimeType = 'image/jpeg';
      else if (header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mimeType = 'image/png';
      else throw new Error('Unsupported image format. WhatsApp Business attachments accept JPEG and PNG images.');
    }
    return { handle, mimeType };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
