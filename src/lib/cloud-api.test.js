import { describe, expect, it } from 'vitest';
import { sendTemplate, sendText } from './cloud-api.js';

const credentials = {
  phone_number_id: 'phone-1',
  access_token: 'access-token',
  graph_version: 'v21.0'
};

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    }
  };
}

describe('cloud-api', () => {
  it('sends text payloads with optional reply context and returns wamid', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse({ messages: [{ id: 'wamid.out' }] });
    };

    const wamid = await sendText('15551234567', 'hello', {
      replyToWamid: 'wamid.in',
      credentials,
      fetchImpl
    });

    expect(wamid).toBe('wamid.out');
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/phone-1/messages');
    expect(calls[0].options.headers).toMatchObject({
      Authorization: 'Bearer access-token',
      'Content-Type': 'application/json'
    });
    expect(calls[0].body).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '15551234567',
      type: 'text',
      text: { body: 'hello' },
      context: { message_id: 'wamid.in' }
    });
  });

  it('sends template payloads and returns wamid', async () => {
    const calls = [];
    const components = [{ type: 'body', parameters: [{ type: 'text', text: 'Ada' }] }];
    const fetchImpl = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return jsonResponse({ messages: [{ id: 'wamid.template' }] });
    };

    await expect(sendTemplate('1555', 'hello_world', 'en_US', components, {
      credentials,
      fetchImpl
    })).resolves.toBe('wamid.template');

    expect(calls[0].body).toEqual({
      messaging_product: 'whatsapp',
      to: '1555',
      type: 'template',
      template: {
        name: 'hello_world',
        language: { code: 'en_US' },
        components
      }
    });
  });

  it('throws sanitized Graph errors and attaches code', async () => {
    const fetchImpl = async () => jsonResponse({
      error: {
        message: 'bad token access-token',
        code: 190,
        type: 'OAuthException'
      }
    }, { ok: false, status: 400 });

    await expect(sendText('1555', 'hello', { credentials, fetchImpl }))
      .rejects.toMatchObject({
        message: 'bad token [redacted]',
        code: 190,
        type: 'OAuthException'
      });
  });

  it('throws before calling Graph when access_token is missing', async () => {
    let called = false;
    await expect(sendText('1555', 'hello', {
      credentials: { ...credentials, access_token: '' },
      fetchImpl: async () => {
        called = true;
      }
    })).rejects.toThrow('missing_access_token');
    expect(called).toBe(false);
  });
});
