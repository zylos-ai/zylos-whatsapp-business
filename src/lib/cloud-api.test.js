import { describe, expect, it } from 'vitest';
import {
  downloadMedia,
  getMediaUrl,
  markRead,
  probePhoneNumber,
  sendMedia,
  sendTemplate,
  sendText,
  uploadMedia
} from './cloud-api.js';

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

function bufferResponse(buffer, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    }
  };
}

function streamResponse(chunks, headers = {}) {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
        controller.close();
      }
    })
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

  it('fetches media metadata and downloads from Graph-returned lookaside URLs', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, headers: options.headers });
      if (String(url).includes('/media-1')) {
        return jsonResponse({
          url: 'https://lookaside.fbsbx.com/media/file',
          mime_type: 'image/png',
          file_size: 3
        });
      }
      return bufferResponse(Buffer.from('abc'));
    };

    const metadata = await getMediaUrl('media-1', { credentials, fetchImpl });
    const buffer = await downloadMedia(metadata.url, { credentials, fetchImpl });

    expect(metadata).toEqual({
      url: 'https://lookaside.fbsbx.com/media/file',
      mime_type: 'image/png',
      file_size: 3
    });
    expect(buffer.toString('utf8')).toBe('abc');
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/media-1');
    expect(calls[1].headers.Authorization).toBe('Bearer access-token');
  });

  it('rejects non-Meta media download hosts', async () => {
    await expect(downloadMedia('https://example.com/file', {
      credentials,
      fetchImpl: async () => bufferResponse(Buffer.from('x'))
    })).rejects.toThrow('invalid_media_url_host');

    await expect(downloadMedia('https://evilfacebook.com/file', {
      credentials,
      fetchImpl: async () => bufferResponse(Buffer.from('x'))
    })).rejects.toThrow('invalid_media_url_host');
  });

  it('follows a redirect to an allowlisted Meta host and re-sends the bearer', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, redirect: opts.redirect, auth: opts.headers.Authorization });
      if (calls.length === 1) {
        return {
          status: 302,
          headers: { get: (h) => (h === 'location' ? 'https://lookaside.fbsbx.com/redirected' : null) }
        };
      }
      return bufferResponse(Buffer.from('redirected-bytes'));
    };
    const buffer = await downloadMedia('https://lookaside.fbsbx.com/media/file', { credentials, fetchImpl });
    expect(buffer.toString('utf8')).toBe('redirected-bytes');
    expect(calls[0].redirect).toBe('manual'); // never auto-follows
    expect(calls[1].url).toBe('https://lookaside.fbsbx.com/redirected');
    expect(calls[1].auth).toBe('Bearer access-token');
  });

  it('fails closed (no bearer leak) when a media redirect points off the Meta allowlist', async () => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, auth: opts.headers.Authorization });
      return {
        status: 302,
        headers: { get: (h) => (h === 'location' ? 'https://evil.example.com/steal' : null) }
      };
    };
    await expect(downloadMedia('https://lookaside.fbsbx.com/media/file', { credentials, fetchImpl }))
      .rejects.toThrow('invalid_media_url_host');
    // The bearer was sent only to the initial allowlisted host, never to the evil redirect target.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://lookaside.fbsbx.com/media/file');
  });

  it('rejects oversized media before reading when content-length exceeds the cap', async () => {
    await expect(downloadMedia('https://lookaside.fbsbx.com/media/file', {
      credentials,
      maxBytes: 2,
      fetchImpl: async () => streamResponse([Buffer.from('abc')], { 'content-length': '3' })
    })).rejects.toMatchObject({ code: 'media_too_large' });
  });

  it('streams media with a running size cap', async () => {
    const ok = await downloadMedia('https://lookaside.fbsbx.com/media/file', {
      credentials,
      maxBytes: 3,
      fetchImpl: async () => streamResponse([Buffer.from('a'), Buffer.from('bc')])
    });
    expect(ok.toString('utf8')).toBe('abc');

    await expect(downloadMedia('https://lookaside.fbsbx.com/media/file', {
      credentials,
      maxBytes: 2,
      fetchImpl: async () => streamResponse([Buffer.from('a'), Buffer.from('bc')])
    })).rejects.toMatchObject({ code: 'media_too_large' });
  });

  it('uploads media with multipart form data and sends image/document media messages', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: options.body });
      if (String(url).endsWith('/media')) return jsonResponse({ id: 'media-uploaded' });
      return jsonResponse({ messages: [{ id: 'wamid.media' }] });
    };

    const mediaId = await uploadMedia(Buffer.from('file'), 'image/png', '../unsafe.png', { credentials, fetchImpl });
    const wamid = await sendMedia('1555', 'document', mediaId, {
      filename: 'safe.pdf',
      replyToWamid: 'wamid.in',
      credentials,
      fetchImpl
    });

    expect(mediaId).toBe('media-uploaded');
    expect(wamid).toBe('wamid.media');
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/phone-1/media');
    expect(calls[0].body.get('messaging_product')).toBe('whatsapp');
    expect(JSON.parse(calls[1].options.body)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '1555',
      type: 'document',
      document: { id: 'media-uploaded', filename: 'safe.pdf' },
      context: { message_id: 'wamid.in' }
    });
  });

  it('rejects invalid outbound media kinds', async () => {
    expect(() => sendMedia('1555', 'video', 'media-1', {
      credentials,
      fetchImpl: async () => jsonResponse({ messages: [{ id: 'wamid.media' }] })
    })).toThrow('invalid_media_kind');
  });

  it('marks inbound messages as read with the Cloud API status payload', async () => {
    const calls = [];
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse({ success: true });
    };

    await expect(markRead('wamid.in', { credentials, fetchImpl })).resolves.toBe(true);

    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/phone-1/messages');
    expect(calls[0].options.method).toBe('POST');
    expect(calls[0].options.headers).toMatchObject({
      Authorization: 'Bearer access-token',
      'Content-Type': 'application/json'
    });
    expect(calls[0].body).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.in'
    });
  });

  it('probes the configured phone number and sanitizes Graph token failures', async () => {
    const calls = [];
    const okFetch = async (url, options) => {
      calls.push({ url, options });
      return jsonResponse({ id: 'phone-1' });
    };

    await expect(probePhoneNumber({ credentials, fetchImpl: okFetch })).resolves.toBe(true);
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/phone-1');
    expect(calls[0].options.headers.Authorization).toBe('Bearer access-token');

    await expect(probePhoneNumber({
      credentials,
      fetchImpl: async () => jsonResponse({
        error: { message: 'bad token access-token', code: 190 }
      }, { ok: false, status: 401 })
    })).rejects.toMatchObject({
      message: 'bad token [redacted]',
      code: 190
    });
  });
});
