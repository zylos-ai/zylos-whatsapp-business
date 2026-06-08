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
