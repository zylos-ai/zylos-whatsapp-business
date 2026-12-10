import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

describe('scripts/send.js CLI', () => {
  const script = fileURLToPath(new URL('./send.js', import.meta.url));
  const endpoint = '1555|type:dm|msg:wamid.in';
  const requests = [];
  let testHome;
  let server;

  beforeAll(async () => {
    testHome = await mkdtemp(path.join(tmpdir(), 'wab-send-test-'));
    server = createServer(async (req, res) => {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      requests.push({ url: req.url, body: JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');

    const dataDir = path.join(testHome, 'zylos/components/whatsapp-business');
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'config.json'), JSON.stringify({ port: server.address().port }));
    await writeFile(path.join(dataDir, '.internal-token'), internalToken);
  });

  beforeEach(() => {
    requests.length = 0;
  });

  afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (testHome) await rm(testHome, { recursive: true, force: true });
  });

  function runSend(args, stdin) {
    return new Promise(resolve => {
      const child = execFile(process.execPath, [script, endpoint, ...args], {
        env: { ...process.env, HOME: testHome },
        timeout: 3000
      }, (error, _stdout, stderr) => resolve({ code: error ? error.code : 0, stderr }));
      child.stdin.end(stdin);
    });
  }

  it('sends the entire argv body with stdin already at EOF', async () => {
    const text = '  Hello, WhatsApp!\nKeep  spacing and "quotes".  ';
    expect(await runSend([text])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([{
      url: '/internal/send',
      body: { endpoint, text, replyToWamid: 'wamid.in' }
    }]);
  });

  it('joins multiple body arguments with spaces', async () => {
    expect(await runSend(['Hello,', 'WhatsApp!'])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([{
      url: '/internal/send',
      body: { endpoint, text: 'Hello, WhatsApp!', replyToWamid: 'wamid.in' }
    }]);
  });

  it('rejects a missing body even when stdin has text', async () => {
    const result = await runSend([], 'ignored stdin');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Usage: send.js <endpoint> <message>');
    expect(requests).toEqual([]);
  });

  it('skips [SKIP] from argv', async () => {
    expect(await runSend(['[SKIP]'])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([]);
  });

  it('sends a template marker from argv', async () => {
    expect(await runSend(['[TEMPLATE:hello:en_US] {"1":"Ada"}'])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([{
      url: '/internal/send',
      body: { endpoint, template: { name: 'hello', lang: 'en_US', params: { 1: 'Ada' } } }
    }]);
  });

  it.each([
    ['[MEDIA:image] /tmp/test image.png', 'image', '/tmp/test image.png'],
    ['[MEDIA:file] /tmp/test file.pdf', 'document', '/tmp/test file.pdf']
  ])('sends the media marker %s from argv', async (marker, kind, filePath) => {
    expect(await runSend([marker])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([{
      url: '/internal/send-media',
      body: { endpoint, kind, path: filePath, replyToWamid: 'wamid.in' }
    }]);
  });

  it('splits long argv text and attaches the reply only to the first chunk', async () => {
    const firstChunk = 'a'.repeat(4096);
    const secondChunk = 'tail';
    expect(await runSend([firstChunk + secondChunk])).toEqual({ code: 0, stderr: '' });
    expect(requests).toEqual([
      { url: '/internal/send', body: { endpoint, text: firstChunk, replyToWamid: 'wamid.in' } },
      { url: '/internal/send', body: { endpoint, text: secondChunk } }
    ]);
  });
});

describe('scripts/send.js', () => {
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
    const exitCode = await main(['1555|type:dm|msg:wamid.in', '[MEDIA:file]/tmp/missing.pdf'], {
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
    const exitCode = await main(['1555|type:dm|msg:wamid.in', 'hello'], {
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
