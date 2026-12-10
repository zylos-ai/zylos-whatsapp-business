import express from 'express';
import { getConfig, getCredentials, isAllowed } from './lib/config.js';
import { sendToC4 } from './lib/c4.js';
import { openDeliveryFile, readDelivery } from './lib/delivery.js';
import {
  downloadMedia,
  getMediaUrl,
  markRead,
  sendMedia,
  sendTemplate,
  sendText,
  uploadMedia
} from './lib/cloud-api.js';
import { buildEndpoint, buildEnvelope, parseEndpoint } from './lib/format.js';
import { verifyInternalToken } from './lib/internal-token.js';
import {
  isMediaTooLarge,
  mediaLimit,
  outboundMediaFile,
  saveInboundMedia
} from './lib/media.js';
import { SERVICE_NAME, VERSION } from './lib/meta.js';
import { verifyHubToken, verifySignature } from './lib/signature.js';

const LOG = '[whatsapp-business]';
const OUTSIDE_WINDOW_ERROR = 'outside_24h_window: free-form not allowed; send an approved template or wait for the user to message first';
const INBOUND_MEDIA_TYPES = new Set(['image', 'document', 'audio', 'video']);
const SKIP_MEDIA_TYPES = new Set(['location', 'contacts', 'sticker']);
const OUTBOUND_MEDIA_TYPES = new Set(['image', 'document']);
const RECEIPT_STATUSES = new Set(['sent', 'delivered', 'read', 'failed']);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function contactNameByWaId(contacts = []) {
  const map = new Map();
  for (const contact of asArray(contacts)) {
    const waId = String(contact?.wa_id || '');
    if (waId) {
      map.set(waId, contact?.profile?.name || '');
    }
  }
  return map;
}

function ownPhoneNumber(credentials) {
  return String(credentials.phone_number_id || '');
}

function webhookTimestampToMs(timestamp) {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric) || numeric <= 0) return Date.now();
  return numeric < 1e12 ? numeric * 1000 : numeric;
}

function mediaPayload(message, type) {
  return message?.[type] || {};
}

function mediaPlaceholder(message, type) {
  const payload = mediaPayload(message, type);
  if (type === 'document') {
    return `[document: ${String(payload.filename || 'document')}]`;
  }
  return `[${type}]`;
}

function mediaCaptionOrPlaceholder(message, type) {
  const payload = mediaPayload(message, type);
  return String(payload.caption || mediaPlaceholder(message, type));
}

export function inboundMediaCleanupOptions(cfg) {
  return {
    maxAgeMs: Math.max(0, Number(cfg?.media?.inboundRetentionDays) || 0) * 24 * 60 * 60 * 1000,
    maxTotalBytes: Math.max(0, Number(cfg?.media?.inboundMaxBytes) || 0)
  };
}

export function extractWebhookMessages(body, credentials, deduper) {
  const ownNumber = ownPhoneNumber(credentials);
  const parsed = [];

  for (const entry of asArray(body?.entry)) {
    for (const change of asArray(entry?.changes)) {
      const value = change?.value || {};
      const metadataPhoneNumberId = String(value?.metadata?.phone_number_id || '');
      if (!ownNumber || metadataPhoneNumberId !== ownNumber) {
        continue;
      }

      const names = contactNameByWaId(value.contacts);
      for (const message of asArray(value.messages)) {
        const id = String(message?.id || '');
        if (!id) continue;

        const from = String(message?.from || '');
        // Dedup runs here, pre-auth, intentionally: Meta retries the SAME wamid
        // on a missed 200, so retry-suppression must happen regardless of the
        // sender's access policy. There's no cache-poisoning risk — wamids are
        // assigned by WhatsApp (a sender can't choose a future legit id) and
        // injecting one would require forging the HMAC webhook signature.
        if (deduper.isDuplicate(id)) {
          continue;
        }
        deduper.markSeen(id);

        parsed.push({
          entryId: entry?.id ? String(entry.id) : '',
          phone_number_id: metadataPhoneNumberId,
          contactName: names.get(from) || '',
          message
        });
      }
    }
  }

  return parsed;
}

export function extractWebhookStatuses(body, credentials) {
  const ownNumber = ownPhoneNumber(credentials);
  const parsed = [];

  for (const entry of asArray(body?.entry)) {
    for (const change of asArray(entry?.changes)) {
      const value = change?.value || {};
      const metadataPhoneNumberId = String(value?.metadata?.phone_number_id || '');
      if (!ownNumber || metadataPhoneNumberId !== ownNumber) {
        continue;
      }

      for (const receipt of asArray(value.statuses)) {
        const status = String(receipt?.status || '');
        const id = String(receipt?.id || '');
        if (!id || !RECEIPT_STATUSES.has(status)) continue;

        parsed.push({
          phone_number_id: metadataPhoneNumberId,
          id,
          status,
          recipient_id: String(receipt?.recipient_id || ''),
          timestamp: String(receipt?.timestamp || ''),
          errors: asArray(receipt?.errors).map(error => ({
            code: error?.code,
            title: String(error?.title || ''),
            message: String(error?.message || '')
          }))
        });
      }
    }
  }

  return parsed;
}

function formatReceiptErrors(errors) {
  if (!errors.length) return 'none';
  return errors
    .map(error => `code=${error.code ?? ''} title="${error.title}" message="${error.message}"`)
    .join('; ');
}

export function logWebhookStatus(status) {
  const base = `outbound=${status.id} recipient=${status.recipient_id} timestamp=${status.timestamp}`;
  if (status.status === 'failed') {
    console.error(`${LOG} Delivery receipt failed ${base} errors=${formatReceiptErrors(status.errors)}`);
    return;
  }
  console.info(`${LOG} Delivery receipt ${status.status} ${base}`);
}

function scheduleMarkRead(wamid, {
  enabled,
  getCredentialsFn,
  markReadFn
}) {
  if (!enabled || !wamid) return;
  Promise.resolve()
    .then(() => markReadFn(wamid, { credentials: getCredentialsFn() }))
    .catch(err => {
      console.warn(`${LOG} Failed to mark inbound message read id=${wamid}: ${err.message}`);
    });
}

export async function handleInboundMessage(event, {
  history,
  windowState = null,
  getConfigFn = getConfig,
  getCredentialsFn = getCredentials,
  isAllowedFn = isAllowed,
  sendToC4Fn = sendToC4,
  getMediaUrlFn = getMediaUrl,
  downloadMediaFn = downloadMedia,
  saveInboundMediaFn = saveInboundMedia,
  markReadFn = markRead
} = {}) {
  if (!history) {
    throw new Error('handleInboundMessage requires history');
  }

  const message = event?.message || {};
  const wamid = String(message.id || '');
  const waId = String(message.from || '');
  const profileName = event?.contactName || waId;
  const type = String(message.type || 'unknown');

  const cfg = getConfigFn();
  const gate = isAllowedFn(waId, profileName, { cfg });
  if (!gate.allowed) {
    console.log(`${LOG} Dropping DM from non-allowed sender ${waId} (dmPolicy=${gate.policy}, reason=${gate.reason})`);
    return;
  }

  // Open/extend the 24h window only AFTER the access gate passes. Recording it
  // before the gate let a non-allowed sender open a window, which could make a
  // later (un-blocked / proactive) send to that wa_id go free-form. No effect
  // for allowed senders; just closes that ordering gap.
  windowState?.recordInbound?.(waId, webhookTimestampToMs(message.timestamp));
  scheduleMarkRead(wamid, {
    enabled: cfg.markReadOnInbound === true,
    getCredentialsFn,
    markReadFn
  });

  if (SKIP_MEDIA_TYPES.has(type)) {
    console.log(`${LOG} Skipping unsupported inbound message type=${type} id=${wamid}`);
    return;
  }

  if (INBOUND_MEDIA_TYPES.has(type)) {
    const credentials = getCredentialsFn();
    const payload = mediaPayload(message, type);
    const mediaId = String(payload.id || '');
    let currentText = mediaCaptionOrPlaceholder(message, type);
    let filePath = '';

    if (!mediaId) {
      currentText = `${currentText} [${type} download failed]`;
    } else {
      try {
        const metadata = await getMediaUrlFn(mediaId, { credentials });
        if (isMediaTooLarge(type, metadata.file_size)) {
          console.log(`${LOG} Skipping inbound ${type} media id=${mediaId}: metadata size too large`);
          currentText = `${currentText} [${type} too large]`;
        } else {
          const buffer = await downloadMediaFn(metadata.url, { credentials, maxBytes: mediaLimit(type) });
          if (isMediaTooLarge(type, buffer.length)) {
            console.log(`${LOG} Skipping inbound ${type} media id=${mediaId}: downloaded size too large`);
            currentText = `${currentText} [${type} too large]`;
          } else {
            filePath = saveInboundMediaFn(mediaId, metadata.mime_type || payload.mime_type, buffer, {
              cleanupOptions: inboundMediaCleanupOptions(cfg)
            });
          }
        }
      } catch (err) {
        console.warn(`${LOG} Failed to download inbound ${type} media id=${mediaId}: ${err.message}`);
        currentText = `${currentText} [${type} download failed]`;
      }
    }

    history.recordInbound({
      wamid,
      from: waId,
      text: currentText,
      ts: message.timestamp || new Date().toISOString()
    });

    const quoted = message.context?.id ? history.getByWamid(message.context.id, waId) : null;
    const envelope = buildEnvelope(event, quoted, { currentText, filePath });
    const endpoint = buildEndpoint(waId, wamid);
    sendToC4Fn('whatsapp-business', endpoint, envelope, {
      onReject: (errMsg) => {
        console.warn(`${LOG} C4 rejected inbound media id=${wamid}: ${errMsg}`);
      }
    });
    return;
  }

  if (type !== 'text') {
    console.log(`${LOG} Skipping unsupported inbound message type=${type} id=${wamid}`);
    return;
  }

  const text = String(message.text?.body ?? '');
  history.recordInbound({
    wamid,
    from: waId,
    text,
    ts: message.timestamp || new Date().toISOString()
  });

  const quoted = message.context?.id ? history.getByWamid(message.context.id, waId) : null;
  const envelope = buildEnvelope(event, quoted);
  const endpoint = buildEndpoint(waId, wamid);

  sendToC4Fn('whatsapp-business', endpoint, envelope, {
    onReject: (errMsg) => {
      console.warn(`${LOG} C4 rejected inbound message id=${wamid}: ${errMsg}`);
    }
  });
}

function jsonError(res, status, message, code) {
  const error = { message };
  if (code !== undefined) error.code = code;
  return res.status(status).json({ ok: false, error });
}

function templateComponentsFromParams(params) {
  if (!params) return [];
  const values = Array.isArray(params)
    ? params
    : Object.entries(params)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, value]) => value);
  const parameters = values.map(value => ({
    type: 'text',
    text: String(value)
  }));
  return parameters.length > 0 ? [{ type: 'body', parameters }] : [];
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj || {}, key);
}

async function handleInternalSend(req, res, {
  getConfigFn,
  getCredentialsFn,
  history,
  windowState,
  sendTextFn,
  sendTemplateFn
}) {
  const body = req.body || {};
  const hasText = hasOwn(body, 'text');
  const hasTemplate = hasOwn(body, 'template');

  if (!body.endpoint) {
    return jsonError(res, 400, 'missing endpoint');
  }
  if ((hasText && hasTemplate) || (!hasText && !hasTemplate)) {
    return jsonError(res, 400, 'exactly one of text or template is required');
  }

  const parsedEndpoint = parseEndpoint(body.endpoint);
  if (!parsedEndpoint.waId || parsedEndpoint.type !== 'dm') {
    return jsonError(res, 400, 'invalid endpoint');
  }

  const cfg = getConfigFn();
  const credentials = getCredentialsFn();
  const replyToWamid = body.replyToWamid ?? parsedEndpoint.msg;

  try {
    if (hasTemplate) {
      const template = body.template || {};
      if (!template.name || !template.lang) {
        return jsonError(res, 400, 'template name and lang are required');
      }
      const textForHistory = `[template:${template.name}:${template.lang}]`;
      const wamid = await sendTemplateFn(
        parsedEndpoint.waId,
        template.name,
        template.lang,
        templateComponentsFromParams(template.params),
        { credentials }
      );
      history?.recordOutgoing?.({ wamid, wa_id: parsedEndpoint.waId, text: textForHistory });
      return res.json({ ok: true, wamid });
    }

    const text = String(body.text ?? '');
    if (!text) {
      return jsonError(res, 400, 'text is required');
    }

    if (windowState?.isWithinWindow?.(parsedEndpoint.waId)) {
      const wamid = await sendTextFn(parsedEndpoint.waId, text, {
        replyToWamid,
        credentials
      });
      history?.recordOutgoing?.({ wamid, wa_id: parsedEndpoint.waId, text });
      return res.json({ ok: true, wamid });
    }

    const defaultTemplate = String(cfg.window?.defaultTemplate || '');
    if (!defaultTemplate) {
      return jsonError(res, 400, OUTSIDE_WINDOW_ERROR);
    }

    const defaultTemplateLang = String(cfg.window?.defaultTemplateLang || 'en_US');
    console.log(`${LOG} Outside 24h window for ${parsedEndpoint.waId}; sending default template ${defaultTemplate}`);
    const wamid = await sendTemplateFn(
      parsedEndpoint.waId,
      defaultTemplate,
      defaultTemplateLang,
      [],
      { credentials }
    );
    history?.recordOutgoing?.({
      wamid,
      wa_id: parsedEndpoint.waId,
      text: `[template:${defaultTemplate}:${defaultTemplateLang}]`
    });
    return res.json({ ok: true, wamid, usedTemplate: true });
  } catch (err) {
    return jsonError(res, 502, err.message || 'send failed', err.code);
  }
}

async function handleInternalSendMedia(req, res, {
  getCredentialsFn,
  history,
  uploadMediaFn,
  sendMediaFn
}) {
  const body = req.body || {};
  const parsedEndpoint = parseEndpoint(body.endpoint);
  const kind = String(body.kind || '');

  if (!body.endpoint) {
    return jsonError(res, 400, 'missing endpoint');
  }
  if (!parsedEndpoint.waId || parsedEndpoint.type !== 'dm') {
    return jsonError(res, 400, 'invalid endpoint');
  }
  if (!OUTBOUND_MEDIA_TYPES.has(kind)) {
    return jsonError(res, 400, 'invalid media kind');
  }
  if (!body.path) {
    return jsonError(res, 400, 'missing media path');
  }

  try {
    const credentials = getCredentialsFn();
    const media = outboundMediaFile(body.path, kind);
    const uploadedId = await uploadMediaFn(media.buffer, media.mimeType, media.filename, { credentials });
    const replyToWamid = body.replyToWamid ?? parsedEndpoint.msg;
    const wamid = await sendMediaFn(parsedEndpoint.waId, kind, uploadedId, {
      filename: media.filename,
      replyToWamid,
      credentials
    });
    const text = kind === 'image' ? '[image]' : `[document:${media.filename}]`;
    history?.recordOutgoing?.({ wamid, wa_id: parsedEndpoint.waId, text });
    return res.json({ ok: true, wamid });
  } catch (err) {
    const status = err.code === 'media_too_large' ? 400 : 502;
    return jsonError(res, status, err.message || 'send media failed', err.code);
  }
}

async function handleInternalSendAttachments(req, res, {
  openDeliveryFileFn, getCredentialsFn, getConfigFn, windowState,
  history, uploadMediaFn, sendMediaFn, sendTextFn
}) {
  if (!getConfigFn().enabled) return jsonError(res, 400, 'whatsapp-business is disabled in config');
  let packet;
  try {
    packet = readDelivery(req.body);
  } catch (error) {
    return jsonError(res, 400, error.message);
  }
  const { waId, type, msg } = parseEndpoint(packet.endpoint_id);
  if (!waId || type !== 'dm') return jsonError(res, 400, 'invalid endpoint');
  if (!packet.attachments) return jsonError(res, 400, 'missing attachments');
  const config = getConfigFn();
  if (config.window?.track !== false && !windowState?.isWithinWindow?.(waId)) {
    return jsonError(res, 400, OUTSIDE_WINDOW_ERROR);
  }

  const files = [];
  const sent = [];
  try {
    for (const attachment of packet.attachments) {
      const kind = attachment.kind === 'file' ? 'document' : 'image';
      try {
        const file = await openDeliveryFileFn(attachment.path, kind);
        files.push({ ...file, kind, name: attachment.name });
      } catch (error) {
        return jsonError(res, 400, `Attachment ${JSON.stringify(attachment.name)} refused. ${error.message}`);
      }
    }

    const credentials = getCredentialsFn();
    const useCaption = packet.content.length <= 1024;
    const sendOptions = () => ({ credentials, replyToWamid: sent.length === 0 ? msg : undefined });
    const remember = (wamid, text, name) => {
      sent.push({ wamid, ...(name ? { name } : {}) });
      history?.recordOutgoing?.({ wamid, wa_id: waId, text });
    };
    if (!useCaption) {
      for (const text of packet.content.match(/[\s\S]{1,4096}/gu)) {
        const wamid = await sendTextFn(waId, text, sendOptions());
        remember(wamid, text);
      }
    }
    for (const [index, file] of files.entries()) {
      const caption = index === 0 && useCaption ? packet.content : '';
      const buffer = await file.handle.readFile();
      if (isMediaTooLarge(file.kind, buffer.length)) throw new Error('media_too_large');
      const uploadedId = await uploadMediaFn(buffer, file.mimeType, file.name, { credentials });
      const wamid = await sendMediaFn(waId, file.kind, uploadedId, {
        ...sendOptions(), filename: file.name, caption
      });
      remember(wamid, caption || `[${file.kind}:${file.name}]`, file.name);
    }
    return res.json({ ok: true, sent });
  } catch (error) {
    const message = Number(error.code) === 131047 ? OUTSIDE_WINDOW_ERROR : error.message;
    const accepted = sent.map(({ wamid, name }) => name ? `${JSON.stringify(name)} (${wamid})` : `text (${wamid})`);
    const progress = accepted.length ? ` Meta accepted ${accepted.join(', ')}. Retrying may duplicate these messages.` : '';
    return jsonError(res, 502, `${message}.${progress}`, error.code);
  } finally {
    await Promise.allSettled(files.map(file => file.handle.close()));
  }
}

export function registerRoutes(app, {
  deduper,
  getCredentialsFn = getCredentials,
  getConfigFn = getConfig,
  history = null,
  windowState = null,
  internalToken = '',
  sendToC4Fn = sendToC4,
  sendTextFn = sendText,
  sendTemplateFn = sendTemplate,
  getMediaUrlFn = getMediaUrl,
  downloadMediaFn = downloadMedia,
  saveInboundMediaFn = saveInboundMedia,
  uploadMediaFn = uploadMedia,
  sendMediaFn = sendMedia,
  openDeliveryFileFn = openDeliveryFile,
  markReadFn = markRead,
  isAllowedFn = isAllowed,
  handleMessage = null
} = {}) {
  if (!deduper) {
    throw new Error('registerRoutes requires a deduper');
  }
  const messageHandler = handleMessage || ((event) => handleInboundMessage(event, {
    history,
    windowState,
    getConfigFn,
    getCredentialsFn,
    isAllowedFn,
    sendToC4Fn,
    getMediaUrlFn,
    downloadMediaFn,
    saveInboundMediaFn,
    markReadFn
  }));

  app.use('/internal', (req, res, next) => {
    const provided = req.get('x-internal-token');
    if (!verifyInternalToken(provided, internalToken)) {
      return res.status(403).json({ ok: false, error: { message: 'unauthorized' } });
    }
    next();
  });

  app.post('/internal/send', express.json({ limit: '128kb' }), (req, res) => {
    handleInternalSend(req, res, {
      getConfigFn,
      getCredentialsFn,
      history,
      windowState,
      sendTextFn,
      sendTemplateFn
    }).catch(err => {
      jsonError(res, 500, err.message || 'send failed', err.code);
    });
  });

  app.post('/internal/send-media', express.json({ limit: '128kb' }), (req, res) => {
    handleInternalSendMedia(req, res, {
      getCredentialsFn,
      history,
      uploadMediaFn,
      sendMediaFn
    }).catch(err => {
      jsonError(res, 500, err.message || 'send media failed', err.code);
    });
  });

  app.post('/internal/send-attachments', express.json({ limit: '128kb' }), (req, res) =>
    handleInternalSendAttachments(req, res, {
      openDeliveryFileFn, getCredentialsFn, getConfigFn, windowState,
      history, uploadMediaFn, sendMediaFn, sendTextFn
    })
  );

  app.get('/health', (_req, res) => {
    const credentials = getCredentialsFn();
    const cfg = getConfigFn();
    const hasCredentials = Boolean(
      credentials.phone_number_id &&
      credentials.access_token &&
      credentials.app_secret &&
      credentials.verify_token
    );
    res.json({
      ok: true,
      service: SERVICE_NAME,
      version: VERSION,
      hasCredentials,
      phone_number_id: Boolean(credentials.phone_number_id),
      windowTracking: Boolean(cfg.window?.track)
    });
  });

  app.get('/webhook', (req, res) => {
    const credentials = getCredentialsFn();
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && verifyHubToken(token, credentials.verify_token)) {
      return res.type('text/plain').status(200).send(String(challenge ?? ''));
    }
    return res.sendStatus(403);
  });

  app.post('/webhook', express.raw({
    type: '*/*',
    limit: '2mb'
  }), (req, res) => {
    const credentials = getCredentialsFn();
    if (!credentials.app_secret) {
      console.warn(`${LOG} Rejecting webhook: WAB_APP_SECRET is not configured`);
      return res.sendStatus(403);
    }

    const signature = req.get('x-hub-signature-256');
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifySignature(rawBody, signature, credentials.app_secret)) {
      return res.sendStatus(403);
    }

    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.sendStatus(400);
    }

    res.sendStatus(200);

    queueMicrotask(async () => {
      try {
        const statuses = extractWebhookStatuses(body, credentials);
        for (const status of statuses) {
          logWebhookStatus(status);
        }

        const events = extractWebhookMessages(body, credentials, deduper);
        for (const event of events) {
          await messageHandler(event);
        }
      } catch (err) {
        console.warn(`${LOG} Failed to process webhook after acknowledgement: ${err.message}`);
      }
    });
  });
}

export function createApp(deps) {
  const app = express();
  registerRoutes(app, deps);
  return app;
}
