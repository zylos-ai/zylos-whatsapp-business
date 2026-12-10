import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { main, parseMediaMarker, parseTemplateMarker, sendContent, splitText } from './send.js';

const config = { enabled: true, port: 3987 };
const internalToken = 'internal-token';

function response(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    }
  };
}

function stdinFrom(text) {
  return Readable.from([text]);
}

describe('scripts/send.js', () => {
  const packet = {
    version: 1, c4_id: 8, channel: 'whatsapp-business', session_group: 'whatsapp-business',
    endpoint_id: '1555|type:dm|msg:wamid.in', content: 'Hello'
  };

  it('takes the endpoint and text from a stdin delivery when invoked without arguments', async () => {
    const calls = [];
    const exitCode = await main([], stdinFrom(JSON.stringify(packet)), {
      config, internalToken,
      fetchImpl: async (url, options) => {
        calls.push([url, JSON.parse(options.body)]);
        return response({ ok: true });
      }
    });
    expect(exitCode).toBe(0);
    expect(calls).toEqual([
      ['http://127.0.0.1:3987/internal/send', {
        endpoint: packet.endpoint_id, text: packet.content, replyToWamid: 'wamid.in'
      }]
    ]);
  });

  it('passes native attachments to the service with the packet body as literal text', async () => {
    const delivery = {
      ...packet,
      content: '[SKIP]',
      attachments: [{ kind: 'file', path: '/tmp/report.pdf', name: 'report.pdf' }]
    };
    const calls = [];
    const exitCode = await main([], stdinFrom(JSON.stringify(delivery)), {
      config, internalToken,
      fetchImpl: async (url, options) => {
        calls.push([url, JSON.parse(options.body)]);
        return response({ ok: true });
      }
    });
    expect(exitCode).toBe(0);
    expect(calls).toEqual([['http://127.0.0.1:3987/internal/send-attachments', delivery]]);
  });

  it('skips [SKIP] without calling /internal/send', async () => {
    let called = false;
    const result = await sendContent('1555|type:dm|msg:wamid.in', '[SKIP]', {
      config,
      internalToken,
      fetchImpl: async () => {
        called = true;
      }
    });

    expect(result).toEqual([]);
    expect(called).toBe(false);
  });

  it('parses explicit template markers', () => {
    expect(parseTemplateMarker('[TEMPLATE:hello_world:en_US] {"1":"Ada"}')).toEqual({
      name: 'hello_world',
      lang: 'en_US',
      params: { 1: 'Ada' }
    });
  });

  it('chunks text and sends replyToWamid on the first chunk only', async () => {
    const calls = [];
    const text = `${'a'.repeat(4096)}${'b'.repeat(10)}`;
    const result = await sendContent('1555|type:dm|msg:wamid.in', text, {
      config,
      internalToken,
      fetchImpl: async (url, options) => {
        calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
        return response({ ok: true, wamid: `wamid.${calls.length}` });
      }
    });

    expect(splitText(text).map(chunk => chunk.length)).toEqual([4096, 10]);
    expect(result).toEqual([
      { ok: true, wamid: 'wamid.1' },
      { ok: true, wamid: 'wamid.2' }
    ]);
    expect(calls.map(call => call.body)).toEqual([
      {
        endpoint: '1555|type:dm|msg:wamid.in',
        text: 'a'.repeat(4096),
        replyToWamid: 'wamid.in'
      },
      {
        endpoint: '1555|type:dm|msg:wamid.in',
        text: 'b'.repeat(10)
      }
    ]);
    expect(calls[0].headers['X-Internal-Token']).toBe('internal-token');
  });

  it('sends template bodies to /internal/send', async () => {
    const calls = [];
    await sendContent('1555|type:dm|msg:wamid.in', '[TEMPLATE:hello:en_US] {"1":"Ada"}', {
      config,
      internalToken,
      fetchImpl: async (_url, options) => {
        calls.push(JSON.parse(options.body));
        return response({ ok: true, wamid: 'wamid.template' });
      }
    });

    expect(calls).toEqual([{
      endpoint: '1555|type:dm|msg:wamid.in',
      template: {
        name: 'hello',
        lang: 'en_US',
        params: { 1: 'Ada' }
      }
    }]);
  });

  it('parses media markers and sends them to /internal/send-media', async () => {
    expect(parseMediaMarker('[MEDIA:image]/tmp/a.png')).toEqual({ kind: 'image', path: '/tmp/a.png' });
    expect(parseMediaMarker('[MEDIA:file] /tmp/report.pdf')).toEqual({ kind: 'document', path: '/tmp/report.pdf' });

    const calls = [];
    await sendContent('1555|type:dm|msg:wamid.in', '[MEDIA:image] /tmp/a.png', {
      config,
      internalToken,
      fetchImpl: async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return response({ ok: true, wamid: 'wamid.media' });
      }
    });

    expect(calls).toEqual([{
      url: 'http://127.0.0.1:3987/internal/send-media',
      body: {
        endpoint: '1555|type:dm|msg:wamid.in',
        kind: 'image',
        path: '/tmp/a.png',
        replyToWamid: 'wamid.in'
      }
    }]);
  });

  it('surfaces media send failures as main non-zero', async () => {
    const exitCode = await main(['1555|type:dm|msg:wamid.in'], stdinFrom('[MEDIA:file]/tmp/missing.pdf'), {
      config,
      internalToken,
      fetchImpl: async () => response({
        ok: false,
        error: { message: 'media_too_large' }
      }, { ok: false, status: 400 })
    });

    expect(exitCode).toBe(1);
  });

  it('surfaces internal send failures as main non-zero', async () => {
    const exitCode = await main(['1555|type:dm|msg:wamid.in'], stdinFrom('hello'), {
      config,
      internalToken,
      fetchImpl: async () => response({
        ok: false,
        error: { message: 'outside_24h_window: free-form not allowed; send an approved template or wait for the user to message first' }
      }, { ok: false, status: 400 })
    });

    expect(exitCode).toBe(1);
  });
});
