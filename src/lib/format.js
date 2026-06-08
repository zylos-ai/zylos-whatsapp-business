export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function messageText(message) {
  return String(message?.text?.body ?? '');
}

export function buildEndpoint(waId, wamid) {
  return `${String(waId ?? '')}|type:dm|msg:${String(wamid ?? '')}`;
}

export function buildEnvelope(event, quoted = null) {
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

  parts.push(`<current-message>${escapeXml(messageText(message))}</current-message>`);
  return parts.join('');
}
