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

function payload({ phoneNumberId = 'phone-1', id = 'wamid.1', from = '15551234567' } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'entry-1',
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: phoneNumberId },
          contacts: [{ wa_id: from, profile: { name: 'Ada' } }],
          messages: [{
            from,
            id,
            timestamp: '1780900000',
            type: 'text',
            text: { body: 'hello' }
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
});
