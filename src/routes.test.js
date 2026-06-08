import crypto from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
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
  type = 'text'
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
            ...(context ? { context } : {})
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

  it('reports health without exposing secrets', async () => {
    const res = await request(app).get('/health').expect(200);

    expect(res.body).toEqual({
      ok: true,
      hasCredentials: true,
      phone_number_id: true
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

  it('default handler skips non-text messages in C3', async () => {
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
    const raw = JSON.stringify(payload({ id: 'wamid.image', type: 'image' }));

    await request(c3App)
      .post('/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(raw))
      .send(raw)
      .expect(200);

    await flushAsyncProcessing();
    expect(sent).toEqual([]);
  });
});
