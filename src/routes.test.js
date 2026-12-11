import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeduper } from './lib/dedup.js';
import { createApp } from './routes.js';

const credentials = {
  phone_number_id: 'phone-1',
  access_token: 'access-token',
  app_secret: 'app-secret',
  verify_token: 'verify-token',
  waba_id: 'waba-1',
  graph_version: 'v21.0'
};

function sign(raw, secret = credentials.app_secret) {
  return `sha256=${crypto.createHmac('sha256', secret).update(Buffer.from(raw)).digest('hex')}`;
}

function payload({
  phoneNumberId = 'phone-1',
  id = 'wamid.1',
  from = '15551234567',
  contactName = 'Ada',
  text = 'hello',
  context = null,
  type = 'text',
  media = {}
} = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'entry-1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: phoneNumberId },
          contacts: [{ wa_id: from, profile: { name: contactName } }],
          messages: [{
            from,
            id,
            timestamp: '1780900000',
            type,
            ...(type === 'text' ? { text: { body: text } } : {}),
            ...(type !== 'text' ? { [type]: media } : {}),
            ...(context ? { context } : {})
          }]
        }
      }]
    }]
  };
}

function statusPayload({
  phoneNumberId = 'phone-1',
  id = 'wamid.out',
  status = 'delivered',
  recipientId = '15551234567',
  timestamp = '1780900001',
  errors = []
} = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'entry-1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: phoneNumberId },
          statuses: [{
            id,
            status,
            recipient_id: recipientId,
            timestamp,
            ...(errors.length ? { errors } : {})
          }]
        }
      }]
    }]
  };
}

async function flushAsyncProcessing() {
  await new Promise(resolve => setImmediate(resolve));
}

describe('webhook routes', () => {
  let processed;
  let app;

  beforeEach(() => {
    processed = [];
    app = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      handleMessage: async (event) => {
        processed.push(event);
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('verifies GET handshake and echoes challenge verbatim', async () => {
    await request(app)
      .get('/webhook')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'verify-token',
        'hub.challenge': 'challenge-123'
      })
      .expect(200, 'challenge-123')
      .expect('Content-Type', /text\/plain/);
  });

  it('rejects GET handshake with wrong token or mode', async () => {
    await request(app)
      .get('/webhook')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'x' })
      .expect(403);

    await request(app)
      .get('/webhook')
      .query({ 'hub.mode': 'unsubscribe', 'hub.verify_token': 'verify-token', 'hub.challenge': 'x' })
      .expect(403);
  });

  it('accepts valid signed POST and processes parsed messages asynchronously', async () => {
    const raw = JSON.stringify(payload());

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed).toHaveLength(1);
    expect(processed[0]).toMatchObject({
      entryId: 'entry-1',
      phone_number_id: 'phone-1',
      contactName: 'Ada'
    });
    expect(processed[0].message.id).toBe('wamid.1');
  });

  it('keeps the 200 acknowledgement even when async handling fails', async () => {
    const raw = JSON.stringify(payload({ id: 'wamid.throw' }));
    const throwingApp = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      handleMessage: async () => {
        throw new Error('handler failed');
      }
    });

    await request(throwingApp)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
  });

  it('verifies over exact raw bytes rather than re-serialized JSON', async () => {
    const raw = '{\n  "entry" : [ { "changes" : [ { "value" : { "metadata" : { "phone_number_id" : "phone-1" }, "contacts" : [ { "wa_id" : "1555", "profile" : { "name" : "Unicode ☃" } } ], "messages" : [ { "from" : "1555", "id" : "wamid.raw", "timestamp" : "1", "type" : "text", "text" : { "body" : "hi ☃" } } ] } } ] } ]\n}';
    const reserialized = JSON.stringify(JSON.parse(raw));
    expect(reserialized).not.toBe(raw);

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed).toHaveLength(1);
    expect(processed[0].message.id).toBe('wamid.raw');
  });

  it('rejects invalid signatures, missing signatures, and missing app_secret', async () => {
    const raw = JSON.stringify(payload());

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw, 'wrong'))
      .send(raw)
      .expect(403);

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .send(raw)
      .expect(403);

    const noSecretApp = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => ({ ...credentials, app_secret: '' }),
      handleMessage: async (event) => processed.push(event)
    });
    await request(noSecretApp)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(403);

    expect(processed).toHaveLength(0);
  });

  it('rejects malformed signed JSON before processing', async () => {
    const raw = '{"entry":[';

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(400);

    await flushAsyncProcessing();
    expect(processed).toHaveLength(0);
  });

  it('drops phone_number_id mismatches and deduplicates repeated wamids', async () => {
    const mismatch = JSON.stringify(payload({ phoneNumberId: 'other-phone', id: 'wamid.drop' }));
    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(mismatch))
      .send(mismatch)
      .expect(200);

    const duplicate = JSON.stringify(payload({ id: 'wamid.dup' }));
    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(duplicate))
      .send(duplicate)
      .expect(200);

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(duplicate))
      .send(duplicate)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed.map(event => event.message.id)).toEqual(['wamid.dup']);
  });

  it('logs status-only webhooks without forwarding them as messages', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const raw = JSON.stringify(statusPayload({ status: 'delivered', id: 'wamid.out.delivered' }));

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed).toEqual([]);
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('Delivery receipt delivered outbound=wamid.out.delivered'));
  });

  it('logs failed status receipts prominently with error details', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const raw = JSON.stringify(statusPayload({
      status: 'failed',
      id: 'wamid.out.failed',
      errors: [{
        code: 131047,
        title: 'Re-engagement message',
        message: 'Message failed outside customer care window'
      }]
    }));

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed).toEqual([]);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Delivery receipt failed outbound=wamid.out.failed'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('code=131047'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Re-engagement message'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('outside customer care window'));
  });

  it('handles mixed messages and statuses in the same webhook', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const body = payload({ id: 'wamid.mixed' });
    body.entry[0].changes[0].value.statuses = [{
      id: 'wamid.out.sent',
      status: 'sent',
      recipient_id: '15551234567',
      timestamp: '1780900002'
    }];
    const raw = JSON.stringify(body);

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('Delivery receipt sent outbound=wamid.out.sent'));
    expect(processed.map(event => event.message.id)).toEqual(['wamid.mixed']);
  });

  it('drops status receipts for phone_number_id mismatches', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const raw = JSON.stringify(statusPayload({
      phoneNumberId: 'other-phone',
      status: 'failed',
      id: 'wamid.out.drop',
      errors: [{ code: 1, title: 'drop', message: 'drop' }]
    }));

    await request(app)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(processed).toEqual([]);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('reports health without exposing secrets', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const res = await request(app).get('/health').expect(200);

    expect(res.body).toEqual({
      ok: true,
      service: 'whatsapp-business',
      version,
      hasCredentials: true,
      phone_number_id: true,
      windowTracking: true
    });
  });

  it('default handler records allowed text DMs and sends the locked C4 envelope', async () => {
    const sent = [];
    const records = [];
    const history = {
      recordInbound(entry) {
        records.push(entry);
      },
      getByWamid(id, waId) {
        if (id === 'wamid.prev' && waId === '15551234567') return { text: 'quoted <body>' };
        return null;
      }
    };
    const c3App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'open', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({
      id: 'wamid.current',
      contactName: 'Ada & Bob',
      text: 'hello <world>',
      context: { id: 'wamid.prev', from: '15550000000' }
    }));

    await request(c3App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(records).toEqual([{
      wamid: 'wamid.current',
      from: '15551234567',
      text: 'hello <world>',
      ts: '1780900000'
    }]);
    expect(sent).toEqual([{
      channel: 'whatsapp-business',
      endpoint: '15551234567|type:dm|msg:wamid.current',
      content: '[WhatsApp DM] Ada &amp; Bob said: ' +
        '<replying-to message-id="wamid.prev" from-user-id="15550000000">quoted &lt;body&gt;</replying-to>' +
        '<current-message>hello &lt;world&gt;</current-message>'
    }]);
    expect(sent[0].content).not.toContain('reply via:');
  });

  it('marks allowed inbound messages as read without blocking forwarding', async () => {
    const sent = [];
    const reads = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c7App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({
        markReadOnInbound: true,
        dmPolicy: 'open',
        owner: { bound: true, wa_id: 'owner', name: 'Owner' }
      }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      markReadFn: (messageId, options) => {
        reads.push({ messageId, options });
        return Promise.resolve(true);
      },
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({ id: 'wamid.read' }));

    await request(c7App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(sent).toHaveLength(1);
    expect(reads).toEqual([{ messageId: 'wamid.read', options: { credentials } }]);
  });

  it('does not mark inbound messages as read when the config gate is off', async () => {
    const reads = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c7App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({
        markReadOnInbound: false,
        dmPolicy: 'open',
        owner: { bound: true, wa_id: 'owner', name: 'Owner' }
      }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      markReadFn: (messageId) => reads.push(messageId),
      sendToC4Fn: () => {}
    });
    const raw = JSON.stringify(payload({ id: 'wamid.unread' }));

    await request(c7App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(reads).toEqual([]);
  });

  it('logs mark-read failures without blocking forwarding', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sent = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c7App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({
        markReadOnInbound: true,
        dmPolicy: 'open',
        owner: { bound: true, wa_id: 'owner', name: 'Owner' }
      }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      markReadFn: () => Promise.reject(new Error('read failed')),
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({ id: 'wamid.readfail' }));

    await request(c7App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(sent).toHaveLength(1);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to mark inbound message read id=wamid.readfail'));
  });

  it('does not open the 24h window for a blocked sender, but does for an allowed one', async () => {
    const windowOpens = [];
    const windowState = {
      recordInbound(waId) { windowOpens.push(waId); },
      isWithinWindow: () => true
    };
    const history = { recordInbound() {}, getByWamid() { return null; } };
    const makeApp = (allowed) => createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'owner', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      windowState,
      isAllowedFn: () => ({ allowed, policy: 'owner', reason: allowed ? 'owner' : 'blocked' }),
      sendToC4Fn: () => {}
    });

    const blockedRaw = JSON.stringify(payload({ id: 'wamid.blocked' }));
    await request(makeApp(false))
      .post('/webhook').set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(blockedRaw)).send(blockedRaw).expect(200);
    await flushAsyncProcessing();
    expect(windowOpens).toEqual([]); // VS4: window NOT opened pre-auth for blocked sender

    const allowedRaw = JSON.stringify(payload({ id: 'wamid.allowed' }));
    await request(makeApp(true))
      .post('/webhook').set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(allowedRaw)).send(allowedRaw).expect(200);
    await flushAsyncProcessing();
    expect(windowOpens).toEqual(['15551234567']); // opened only after the gate passed
  });

  it('default handler drops blocked DMs without recording or forwarding', async () => {
    const sent = [];
    const records = [];
    const history = {
      recordInbound(entry) {
        records.push(entry);
      },
      getByWamid() {
        return null;
      }
    };
    const c3App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'owner', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      isAllowedFn: () => ({ allowed: false, policy: 'owner', reason: 'blocked' }),
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({ id: 'wamid.blocked' }));

    await request(c3App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(records).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('does not mark blocked inbound messages as read', async () => {
    const reads = [];
    const history = {
      recordInbound() {
        throw new Error('should not record');
      },
      getByWamid() {
        return null;
      }
    };
    const c7App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({
        markReadOnInbound: true,
        dmPolicy: 'owner',
        owner: { bound: true, wa_id: 'owner', name: 'Owner' }
      }),
      history,
      isAllowedFn: () => ({ allowed: false, policy: 'owner', reason: 'blocked' }),
      markReadFn: (messageId) => reads.push(messageId),
      sendToC4Fn: () => {
        throw new Error('should not forward');
      }
    });
    const raw = JSON.stringify(payload({ id: 'wamid.blocked-read' }));

    await request(c7App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(reads).toEqual([]);
  });

  it('default handler skips unsupported non-text messages in C5', async () => {
    const sent = [];
    const history = {
      recordInbound() {
        throw new Error('should not record');
      },
      getByWamid() {
        return null;
      }
    };
    const c3App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'open', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({ id: 'wamid.location', type: 'location' }));

    await request(c3App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(sent).toEqual([]);
  });

  it('default handler downloads inbound image media, saves it, and appends a file trailer', async () => {
    const sent = [];
    const records = [];
    const saved = [];
    const downloads = [];
    const history = {
      recordInbound(entry) {
        records.push(entry);
      },
      getByWamid() {
        return null;
      }
    };
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({
        dmPolicy: 'open',
        owner: { bound: true, wa_id: 'owner', name: 'Owner' },
        media: { inboundRetentionDays: 2, inboundMaxBytes: 1234 }
      }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      getMediaUrlFn: async () => ({ url: 'https://lookaside.fbsbx.com/media/1', mime_type: 'image/png', file_size: 3 }),
      downloadMediaFn: async (url, opts) => {
        downloads.push({ url, maxBytes: opts.maxBytes });
        return Buffer.from('abc');
      },
      saveInboundMediaFn: (mediaId, mimeType, buffer, opts) => {
        saved.push({ mediaId, mimeType, buffer: buffer.toString('utf8'), cleanupOptions: opts.cleanupOptions });
        return '/abs/media-1.png';
      },
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({
      id: 'wamid.image',
      type: 'image',
      media: { id: 'media-1', caption: 'caption <x>' }
    }));

    await request(c5App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(downloads).toEqual([{ url: 'https://lookaside.fbsbx.com/media/1', maxBytes: 5 * 1024 * 1024 }]);
    expect(saved).toEqual([{
      mediaId: 'media-1',
      mimeType: 'image/png',
      buffer: 'abc',
      cleanupOptions: { maxAgeMs: 2 * 24 * 60 * 60 * 1000, maxTotalBytes: 1234 }
    }]);
    expect(records).toEqual([{ wamid: 'wamid.image', from: '15551234567', text: 'caption <x>', ts: '1780900000' }]);
    expect(sent).toEqual([{
      channel: 'whatsapp-business',
      endpoint: '15551234567|type:dm|msg:wamid.image',
      content: '[WhatsApp DM] Ada said: <current-message>caption &lt;x&gt;</current-message> ---- file: /abs/media-1.png'
    }]);
  });

  it('default handler forwards media placeholders without a trailer on download failure', async () => {
    const sent = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'open', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      getMediaUrlFn: async () => {
        throw new Error('Graph failed');
      },
      sendToC4Fn: (channel, endpoint, content) => sent.push({ channel, endpoint, content })
    });
    const raw = JSON.stringify(payload({
      id: 'wamid.doc',
      type: 'document',
      media: { id: 'media-doc', filename: 'report.pdf' }
    }));

    await request(c5App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(sent[0].content).toBe(
      '[WhatsApp DM] Ada said: <current-message>[document: report.pdf] [document download failed]</current-message>'
    );
  });

  it('default handler skips oversized inbound media but forwards a note', async () => {
    const sent = [];
    const saved = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'open', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      getMediaUrlFn: async () => ({ url: 'https://lookaside.fbsbx.com/media/1', mime_type: 'image/png', file_size: 5 * 1024 * 1024 + 1 }),
      saveInboundMediaFn: () => saved.push('saved'),
      sendToC4Fn: (_channel, _endpoint, content) => sent.push(content)
    });
    const raw = JSON.stringify(payload({
      id: 'wamid.large',
      type: 'image',
      media: { id: 'media-large' }
    }));

    await request(c5App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(saved).toEqual([]);
    expect(sent[0]).toBe('[WhatsApp DM] Ada said: <current-message>[image] [image too large]</current-message>');
  });

  it('records inbound window state before forwarding', async () => {
    const windowRecords = [];
    const history = {
      recordInbound() {},
      getByWamid() {
        return null;
      }
    };
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ dmPolicy: 'open', owner: { bound: true, wa_id: 'owner', name: 'Owner' } }),
      history,
      windowState: {
        recordInbound(waId, ts) {
          windowRecords.push({ waId, ts });
        }
      },
      isAllowedFn: () => ({ allowed: true, policy: 'open', reason: 'open' }),
      sendToC4Fn: () => {}
    });
    const raw = JSON.stringify(payload({ id: 'wamid.window' }));

    await request(c4App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(windowRecords).toEqual([{ waId: '15551234567', ts: 1780900000000 }]);
  });

  it('guards /internal/send with the internal token', async () => {
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      internalToken: 'internal-token'
    });

    await request(c4App)
      .post('/internal/send')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', text: 'hello' })
      .expect(403, {
        ok: false,
        error: { message: 'unauthorized' }
      });
  });

  it('sends free-form text inside the 24h window and records outgoing history', async () => {
    const sent = [];
    const outgoing = [];
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ window: { defaultTemplate: '', defaultTemplateLang: 'en_US' } }),
      internalToken: 'internal-token',
      windowState: { isWithinWindow: () => true },
      history: {
        recordOutgoing(entry) {
          outgoing.push(entry);
        }
      },
      sendTextFn: async (to, text, options) => {
        sent.push({ to, text, options });
        return 'wamid.text';
      }
    });

    await request(c4App)
      .post('/internal/send')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', text: 'hello' })
      .expect(200, { ok: true, wamid: 'wamid.text' });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: '1555',
      text: 'hello',
      options: {
        replyToWamid: 'wamid.in',
        credentials
      }
    });
    expect(outgoing).toEqual([{ wamid: 'wamid.text', wa_id: '1555', text: 'hello' }]);
  });

  it('falls back to the configured template outside the 24h window', async () => {
    const templates = [];
    const outgoing = [];
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ window: { defaultTemplate: 'default_followup', defaultTemplateLang: 'en_US' } }),
      internalToken: 'internal-token',
      windowState: { isWithinWindow: () => false },
      history: {
        recordOutgoing(entry) {
          outgoing.push(entry);
        }
      },
      sendTemplateFn: async (to, name, lang, components, options) => {
        templates.push({ to, name, lang, components, options });
        return 'wamid.template';
      }
    });

    await request(c4App)
      .post('/internal/send')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', text: 'hello' })
      .expect(200, { ok: true, wamid: 'wamid.template', usedTemplate: true });

    expect(templates).toEqual([{
      to: '1555',
      name: 'default_followup',
      lang: 'en_US',
      components: [],
      options: { credentials }
    }]);
    expect(outgoing).toEqual([{
      wamid: 'wamid.template',
      wa_id: '1555',
      text: '[template:default_followup:en_US]'
    }]);
  });

  it('fails deterministically outside the 24h window with no default template', async () => {
    let called = false;
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ window: { defaultTemplate: '', defaultTemplateLang: 'en_US' } }),
      internalToken: 'internal-token',
      windowState: { isWithinWindow: () => false },
      sendTextFn: async () => {
        called = true;
      },
      sendTemplateFn: async () => {
        called = true;
      }
    });

    const res = await request(c4App)
      .post('/internal/send')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', text: 'hello' })
      .expect(400);

    expect(res.body).toEqual({
      ok: false,
      error: {
        message: 'outside_24h_window: free-form not allowed; send an approved template or wait for the user to message first'
      }
    });
    expect(called).toBe(false);
  });

  it('allows explicit templates regardless of the 24h window', async () => {
    const templates = [];
    const outgoing = [];
    const c4App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      getConfigFn: () => ({ window: { defaultTemplate: '', defaultTemplateLang: 'en_US' } }),
      internalToken: 'internal-token',
      windowState: { isWithinWindow: () => false },
      history: {
        recordOutgoing(entry) {
          outgoing.push(entry);
        }
      },
      sendTemplateFn: async (to, name, lang, components) => {
        templates.push({ to, name, lang, components });
        return 'wamid.explicit';
      }
    });

    await request(c4App)
      .post('/internal/send')
      .set('X-Internal-Token', 'internal-token')
      .send({
        endpoint: '1555|type:dm|msg:wamid.in',
        template: {
          name: 'hello_world',
          lang: 'en_US',
          params: { 2: 'second', 1: 'first' }
        }
      })
      .expect(200, { ok: true, wamid: 'wamid.explicit' });

    expect(templates).toEqual([{
      to: '1555',
      name: 'hello_world',
      lang: 'en_US',
      components: [{
        type: 'body',
        parameters: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' }
        ]
      }]
    }]);
    expect(outgoing).toEqual([{ wamid: 'wamid.explicit', wa_id: '1555', text: '[template:hello_world:en_US]' }]);
  });

  it('guards /internal/send-media with the internal token', async () => {
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      internalToken: 'internal-token'
    });

    await request(c5App)
      .post('/internal/send-media')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', kind: 'image', path: '/tmp/x.jpg' })
      .expect(403, {
        ok: false,
        error: { message: 'unauthorized' }
      });
  });

  it('uploads and sends outbound media through /internal/send-media', async () => {
    const tempFile = await import('node:fs').then(fs => {
      const filePath = `/tmp/wab-route-media-${Date.now()}.pdf`;
      fs.writeFileSync(filePath, 'pdf');
      return filePath;
    });
    const uploads = [];
    const sends = [];
    const outgoing = [];
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      internalToken: 'internal-token',
      history: {
        recordOutgoing(entry) {
          outgoing.push(entry);
        }
      },
      uploadMediaFn: async (buffer, mimeType, filename, options) => {
        uploads.push({ buffer: buffer.toString('utf8'), mimeType, filename, options });
        return 'media-uploaded';
      },
      sendMediaFn: async (to, kind, mediaId, options) => {
        sends.push({ to, kind, mediaId, options });
        return 'wamid.media';
      }
    });

    await request(c5App)
      .post('/internal/send-media')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', kind: 'document', path: tempFile })
      .expect(200, { ok: true, wamid: 'wamid.media' });

    expect(uploads[0]).toMatchObject({
      buffer: 'pdf',
      mimeType: 'application/pdf',
      filename: tempFile.split('/').pop(),
      options: { credentials }
    });
    expect(sends[0]).toMatchObject({
      to: '1555',
      kind: 'document',
      mediaId: 'media-uploaded',
      options: {
        filename: tempFile.split('/').pop(),
        replyToWamid: 'wamid.in',
        credentials
      }
    });
    expect(outgoing).toEqual([{ wamid: 'wamid.media', wa_id: '1555', text: `[document:${tempFile.split('/').pop()}]` }]);
    await import('node:fs').then(fs => fs.unlinkSync(tempFile));
  });

  it('rejects invalid outbound media kind', async () => {
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      internalToken: 'internal-token'
    });

    const res = await request(c5App)
      .post('/internal/send-media')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', kind: 'video', path: '/tmp/x.mp4' })
      .expect(400);

    expect(res.body.error.message).toBe('invalid media kind');
  });

  it('rejects oversized outbound media before upload', async () => {
    const fs = await import('node:fs');
    const tempFile = `/tmp/wab-route-large-${Date.now()}.jpg`;
    fs.writeFileSync(tempFile, Buffer.alloc(5 * 1024 * 1024 + 1));
    let uploaded = false;
    const c5App = createApp({
      deduper: createDeduper(),
      getCredentialsFn: () => credentials,
      internalToken: 'internal-token',
      uploadMediaFn: async () => {
        uploaded = true;
      }
    });

    const res = await request(c5App)
      .post('/internal/send-media')
      .set('X-Internal-Token', 'internal-token')
      .send({ endpoint: '1555|type:dm|msg:wamid.in', kind: 'image', path: tempFile })
      .expect(400);

    expect(res.body).toEqual({
      ok: false,
      error: {
        message: 'media_too_large',
        code: 'media_too_large'
      }
    });
    expect(uploaded).toBe(false);
    fs.unlinkSync(tempFile);
  });
});
