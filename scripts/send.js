#!/usr/bin/env node
/**
 * C4 Communication Bridge Interface for zylos-whatsapp-business.
 *
 * Usage:
 *   node scripts/send.js <endpoint> < message.txt
 *   node scripts/send.js < delivery.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, getConfig } from '../src/lib/config.js';
import { parseEndpoint } from '../src/lib/format.js';
import { readDelivery } from '../src/lib/delivery.js';

export const MAX_TEXT_CHARS = 4096;

export function splitText(text, maxChars = MAX_TEXT_CHARS) {
  const input = String(text ?? '');
  if (input.length <= maxChars) return [input];
  const chunks = [];
  for (let offset = 0; offset < input.length; offset += maxChars) {
    chunks.push(input.slice(offset, offset + maxChars));
  }
  return chunks;
}

export function parseTemplateMarker(content) {
  const match = String(content ?? '').match(/^\[TEMPLATE:([^:\]]+):([^\]]+)\]\s*(.*)$/s);
  if (!match) return null;
  const [, name, lang, rawParams] = match;
  let params = undefined;
  if (rawParams.trim()) {
    params = JSON.parse(rawParams.trim());
  }
  return { name, lang, params };
}

export function parseMediaMarker(content) {
  const text = String(content ?? '');
  if (text.startsWith('[MEDIA:image]')) {
    return { kind: 'image', path: text.slice('[MEDIA:image]'.length).trim() };
  }
  if (text.startsWith('[MEDIA:file]')) {
    return { kind: 'document', path: text.slice('[MEDIA:file]'.length).trim() };
  }
  return null;
}

export function readInternalToken(filePath = path.join(DATA_DIR, '.internal-token')) {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

export function readStdin(stdin = process.stdin) {
  return new Promise((resolve, reject) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', chunk => {
      data += chunk;
    });
    stdin.on('error', reject);
    stdin.on('end', () => resolve(data));
  });
}

async function postInternalSend(endpoint, payload, {
  config = getConfig(),
  internalToken = readInternalToken(),
  fetchImpl = fetch
} = {}) {
  if (!internalToken) {
    throw new Error('Internal token not found. Is the whatsapp-business service running?');
  }

  const response = await fetchImpl(`http://127.0.0.1:${config.port || 3987}/internal/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Token': internalToken
    },
    body: JSON.stringify({
      endpoint,
      ...payload
    }),
    signal: AbortSignal.timeout(15000)
  });

  let result = null;
  try {
    result = await response.json();
  } catch {
    result = null;
  }

  if (!response.ok || result?.ok === false) {
    throw new Error(result?.error?.message || `HTTP ${response.status}`);
  }
  return result;
}

async function postInternalSendMedia(payload, {
  config = getConfig(),
  internalToken = readInternalToken(),
  fetchImpl = fetch
} = {}, nativeAttachments = false) {
  if (!internalToken) {
    throw new Error('Internal token not found. Is the whatsapp-business service running?');
  }

  const route = nativeAttachments ? 'send-attachments' : 'send-media';
  const response = await fetchImpl(`http://127.0.0.1:${config.port || 3987}/internal/${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Token': internalToken
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(nativeAttachments ? 650000 : 30000)
  });

  let result = null;
  try {
    result = await response.json();
  } catch {
    result = null;
  }

  if (!response.ok || result?.ok === false) {
    throw new Error(result?.error?.message || `HTTP ${response.status}`);
  }
  return result;
}

export async function sendContent(endpoint, content, {
  config = getConfig(),
  internalToken = readInternalToken(),
  fetchImpl = fetch
} = {}) {
  const message = String(content ?? '');
  if (message.trim() === '[SKIP]') return [];

  if (!config.enabled) {
    throw new Error('whatsapp-business is disabled in config');
  }

  const template = parseTemplateMarker(message);
  if (template) {
    return [await postInternalSend(endpoint, { template }, { config, internalToken, fetchImpl })];
  }

  const parsedEndpoint = parseEndpoint(endpoint);
  const media = parseMediaMarker(message);
  if (media) {
    const payload = {
      endpoint,
      kind: media.kind,
      path: media.path
    };
    if (parsedEndpoint.msg) {
      payload.replyToWamid = parsedEndpoint.msg;
    }
    return [await postInternalSendMedia(payload, { config, internalToken, fetchImpl })];
  }

  const chunks = splitText(message);
  const results = [];
  for (let i = 0; i < chunks.length; i += 1) {
    const payload = { text: chunks[i] };
    if (i === 0 && parsedEndpoint.msg) {
      payload.replyToWamid = parsedEndpoint.msg;
    }
    results.push(await postInternalSend(endpoint, payload, { config, internalToken, fetchImpl }));
  }
  return results;
}

export async function main(argv = process.argv.slice(2), stdin = process.stdin, deps = {}) {
  try {
    if (argv.length > 0) {
      const [endpoint] = argv;
      const content = await readStdin(stdin);
      await sendContent(endpoint, content, deps);
      return 0;
    }
    if (stdin.isTTY) throw new Error('Usage: send.js <endpoint> <message>, or pipe a C4 delivery packet');
    const packet = readDelivery(JSON.parse(await readStdin(stdin)));
    if (packet.attachments) {
      if (!(deps.config ?? getConfig()).enabled) throw new Error('whatsapp-business is disabled in config');
      await postInternalSendMedia(packet, deps, true);
      return 0;
    }
    await sendContent(packet.endpoint_id, packet.content, deps);
    return 0;
  } catch (err) {
    console.error(`Error: ${err.message}`);
    return 1;
  }
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  main().then(code => process.exit(code));
}
