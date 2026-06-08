import express from 'express';
import { getConfig, getCredentials, isAllowed } from './lib/config.js';
import { sendToC4 } from './lib/c4.js';
import { sendTemplate, sendText } from './lib/cloud-api.js';
import { buildEndpoint, buildEnvelope, parseEndpoint } from './lib/format.js';
import { verifyInternalToken } from './lib/internal-token.js';
import { verifyHubToken, verifySignature } from './lib/signature.js';

const LOG = '[whatsapp-business]';
const OUTSIDE_WINDOW_ERROR = 'outside_24h_window: free-form not allowed; send an approved template or wait for the user to message first';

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

export async function handleInboundMessage(event, {
  history,
  windowState = null,
  getConfigFn = getConfig,
  isAllowedFn = isAllowed,
  sendToC4Fn = sendToC4
} = {}) {
  if (!history) {
    throw new Error('handleInboundMessage requires history');
  }

  const message = event?.message || {};
  const wamid = String(message.id || '');
  const waId = String(message.from || '');
  const profileName = event?.contactName || waId;
  const type = String(message.type || 'unknown');

  windowState?.recordInbound?.(waId, webhookTimestampToMs(message.timestamp));

  if (type !== 'text') {
    console.log(`${LOG} Skipping unsupported inbound message type=${type} id=${wamid}`);
    return;
  }

  const gate = isAllowedFn(waId, profileName, { cfg: getConfigFn() });
  if (!gate.allowed) {
    console.log(`${LOG} Dropping DM from non-allowed sender ${waId} (dmPolicy=${gate.policy}, reason=${gate.reason})`);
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
    isAllowedFn,
    sendToC4Fn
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
