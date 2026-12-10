const GRAPH_BASE = 'https://graph.facebook.com';

function requireCredential(credentials, name) {
  const value = String(credentials?.[name] || '');
  if (!value) {
    throw new Error(`missing_${name}`);
  }
  return value;
}

function graphUrl(credentials) {
  const graphVersion = requireCredential(credentials, 'graph_version');
  const phoneNumberId = requireCredential(credentials, 'phone_number_id');
  return `${GRAPH_BASE}/${encodeURIComponent(graphVersion)}/${encodeURIComponent(phoneNumberId)}/messages`;
}

function graphVersionUrl(credentials, id) {
  const graphVersion = requireCredential(credentials, 'graph_version');
  return `${GRAPH_BASE}/${encodeURIComponent(graphVersion)}/${encodeURIComponent(String(id))}`;
}

function graphMediaUploadUrl(credentials) {
  const graphVersion = requireCredential(credentials, 'graph_version');
  const phoneNumberId = requireCredential(credentials, 'phone_number_id');
  return `${GRAPH_BASE}/${encodeURIComponent(graphVersion)}/${encodeURIComponent(phoneNumberId)}/media`;
}

function graphErrorMessage(body, status) {
  const error = body?.error || {};
  return error.message || `Graph API request failed (${status})`;
}

export async function sendMessage(payload, {
  credentials,
  fetchImpl = fetch
} = {}) {
  const accessToken = requireCredential(credentials, 'access_token');
  const response = await fetchImpl(graphUrl(credentials), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000)
  });

  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const message = graphErrorMessage(body, response.status).replaceAll(accessToken, '[redacted]');
    const err = new Error(message);
    if (body?.error?.code !== undefined) err.code = body.error.code;
    if (body?.error?.type) err.type = body.error.type;
    throw err;
  }

  const wamid = body?.messages?.[0]?.id;
  if (!wamid) {
    throw new Error('Graph API response missing wamid');
  }
  return String(wamid);
}

export function sendText(to, body, {
  replyToWamid,
  credentials,
  fetchImpl = fetch
} = {}) {
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to),
    type: 'text',
    text: { body: String(body) },
    ...(replyToWamid ? { context: { message_id: String(replyToWamid) } } : {})
  };
  return sendMessage(payload, { credentials, fetchImpl });
}

export function sendTemplate(to, name, lang, components = [], {
  credentials,
  fetchImpl = fetch
} = {}) {
  const payload = {
    messaging_product: 'whatsapp',
    to: String(to),
    type: 'template',
    template: {
      name: String(name),
      language: { code: String(lang) },
      components
    }
  };
  return sendMessage(payload, { credentials, fetchImpl });
}

async function parseJsonResponse(response, accessToken) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const message = graphErrorMessage(body, response.status).replaceAll(accessToken, '[redacted]');
    const err = new Error(message);
    if (body?.error?.code !== undefined) err.code = body.error.code;
    if (body?.error?.type) err.type = body.error.type;
    throw err;
  }
  return body;
}

export async function getMediaUrl(mediaId, {
  credentials,
  fetchImpl = fetch
} = {}) {
  const accessToken = requireCredential(credentials, 'access_token');
  const response = await fetchImpl(graphVersionUrl(credentials, mediaId), {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30000)
  });
  const body = await parseJsonResponse(response, accessToken);
  if (!body?.url) throw new Error('Graph API media response missing url');
  return {
    url: String(body.url),
    mime_type: String(body.mime_type || ''),
    file_size: Number(body.file_size || 0)
  };
}

function assertMetaMediaUrl(urlValue) {
  const parsed = new URL(String(urlValue));
  const host = parsed.hostname.toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    !(
      host === 'facebook.com' ||
      host.endsWith('.facebook.com') ||
      host === 'fbsbx.com' ||
      host.endsWith('.fbsbx.com')
    )
  ) {
    throw new Error('invalid_media_url_host');
  }
}

export async function downloadMedia(url, {
  credentials,
  maxBytes = 0,
  fetchImpl = fetch
} = {}) {
  const accessToken = requireCredential(credentials, 'access_token');
  let target = String(url);
  assertMetaMediaUrl(target);
  // Follow redirects manually, re-validating each hop's host against the Meta
  // allowlist BEFORE re-sending the bearer token. fetch's default
  // redirect:'follow' would resend `Authorization` to a redirected host without
  // re-checking the allowlist — a token-exfiltration vector if a Meta URL ever
  // 3xx'd off-domain. Off-allowlist redirects fail closed here.
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetchImpl(target, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(30000)
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      if (!location) throw new Error('Media download failed (redirect without location)');
      target = new URL(location, target).toString();
      assertMetaMediaUrl(target);
      continue;
    }
    if (!response.ok) {
      throw new Error(`Media download failed (${response.status})`);
    }
    return readResponseBody(response, maxBytes);
  }
  throw new Error('Media download failed (too many redirects)');
}

async function readResponseBody(response, maxBytes = 0) {
  const limit = Math.max(0, Number(maxBytes) || 0);
  const contentLength = Number(response.headers?.get?.('content-length') || 0);
  if (limit > 0 && contentLength > limit) {
    const err = new Error('media_too_large');
    err.code = 'media_too_large';
    throw err;
  }

  if (!response.body) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (limit > 0 && buffer.length > limit) {
      const err = new Error('media_too_large');
      err.code = 'media_too_large';
      throw err;
    }
    return buffer;
  }

  const chunks = [];
  let total = 0;
  const pushChunk = (chunk) => {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (limit > 0 && total > limit) {
      const err = new Error('media_too_large');
      err.code = 'media_too_large';
      throw err;
    }
    chunks.push(buffer);
  };

  if (typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pushChunk(value);
      }
    } finally {
      reader.releaseLock?.();
    }
  } else {
    for await (const chunk of response.body) {
      pushChunk(chunk);
    }
  }
  return Buffer.concat(chunks, total);
}

export async function uploadMedia(buffer, mimeType, filename, {
  credentials,
  fetchImpl = fetch
} = {}) {
  const accessToken = requireCredential(credentials, 'access_token');
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('file', new Blob([buffer], { type: String(mimeType || 'application/octet-stream') }), String(filename || 'file.bin'));

  const response = await fetchImpl(graphMediaUploadUrl(credentials), {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    signal: AbortSignal.timeout(30000)
  });
  const body = await parseJsonResponse(response, accessToken);
  if (!body?.id) throw new Error('Graph API upload response missing media id');
  return String(body.id);
}

export function sendMedia(to, kind, mediaId, {
  filename,
  caption,
  replyToWamid,
  credentials,
  fetchImpl = fetch
} = {}) {
  const normalizedKind = String(kind);
  if (normalizedKind !== 'image' && normalizedKind !== 'document') {
    throw new Error('invalid_media_kind');
  }
  const mediaKey = normalizedKind;
  const mediaPayload = mediaKey === 'document'
    ? { id: String(mediaId), filename: String(filename || 'document') }
    : { id: String(mediaId) };
  if (caption) mediaPayload.caption = caption;
  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: String(to),
    type: mediaKey,
    [mediaKey]: mediaPayload,
    ...(replyToWamid ? { context: { message_id: String(replyToWamid) } } : {})
  };
  return sendMessage(payload, { credentials, fetchImpl });
}

export async function markRead(messageId, {
  credentials,
  fetchImpl = fetch
} = {}) {
  const payload = {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: String(messageId)
  };
  const accessToken = requireCredential(credentials, 'access_token');
  const response = await fetchImpl(graphUrl(credentials), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000)
  });
  await parseJsonResponse(response, accessToken);
  return true;
}

export async function probePhoneNumber({
  credentials,
  fetchImpl = fetch
} = {}) {
  const accessToken = requireCredential(credentials, 'access_token');
  const phoneNumberId = requireCredential(credentials, 'phone_number_id');
  const response = await fetchImpl(graphVersionUrl(credentials, phoneNumberId), {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30000)
  });
  await parseJsonResponse(response, accessToken);
  return true;
}
