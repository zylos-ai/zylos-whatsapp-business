import express from 'express';
import { getCredentials } from './lib/config.js';
import { verifyHubToken, verifySignature } from './lib/signature.js';

const LOG = '[whatsapp-business]';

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

export async function defaultHandleMessage(event) {
  const id = event?.message?.id || '';
  const from = event?.message?.from || '';
  const type = event?.message?.type || 'unknown';
  console.log(`${LOG} Parsed inbound message id=${id} from=${from} type=${type}`);
}

export function registerRoutes(app, {
  deduper,
  getCredentialsFn = getCredentials,
  handleMessage = defaultHandleMessage
} = {}) {
  if (!deduper) {
    throw new Error('registerRoutes requires a deduper');
  }

  app.get('/health', (_req, res) => {
    const credentials = getCredentialsFn();
    const hasCredentials = Boolean(
      credentials.phone_number_id &&
      credentials.access_token &&
      credentials.app_secret &&
      credentials.verify_token
    );
    res.json({
      ok: true,
      hasCredentials,
      phone_number_id: Boolean(credentials.phone_number_id)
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
          await handleMessage(event);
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
