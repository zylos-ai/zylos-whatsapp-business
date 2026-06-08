export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function messageText(message, overrideText) {
  if (overrideText !== undefined) return String(overrideText);
  return String(message?.text?.body ?? '');
}

export function buildEndpoint(waId, wamid) {
  return `${String(waId ?? '')}|type:dm|msg:${String(wamid ?? '')}`;
}

export function parseEndpoint(endpoint) {
  const [waId, ...parts] = String(endpoint || '').split('|');
  const result = { waId: String(waId || ''), type: '', msg: '' };
  for (const part of parts) {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = part.slice(0, colonIdx);
    const value = part.slice(colonIdx + 1);
    if (key === 'type' || key === 'msg') {
      result[key] = value;
    }
  }
  return result;
}

export function buildEnvelope(event, quoted = null, {
  currentText,
  filePath
} = {}) {
  const message = event?.message || {};
  const waId = String(message.from || '');
  const username = event?.contactName ? String(event.contactName) : waId;
  const context = message.context || null;
  const parts = [`[WhatsApp DM] ${escapeXml(username)} said: `];

  if (context) {
    const messageId = String(context.id ?? '');
    const fromUserId = String(context.from ?? '');
    const quotedText = quoted?.text ?? '';
    parts.push(
      `<replying-to message-id="${escapeXml(messageId)}" from-user-id="${escapeXml(fromUserId)}">` +
      `${escapeXml(quotedText)}</replying-to>`
    );
  }

  parts.push(`<current-message>${escapeXml(messageText(message, currentText))}</current-message>`);
  if (filePath) {
    parts.push(` ---- file: ${String(filePath)}`);
  }
  return parts.join('');
}
