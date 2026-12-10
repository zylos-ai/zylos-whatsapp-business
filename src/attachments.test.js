import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './routes.js';
import { createDeduper } from './lib/dedup.js';

const image = { kind: 'image', path: '/tmp/image.png', name: 'image.png' };
const file = { kind: 'file', path: '/tmp/original.pdf', name: 'report.pdf' };
const reply = 'wamid.in';

function setup(options = {}) {
  const close = vi.fn(async () => {});
  const openDeliveryFileFn = vi.fn(async () => ({
    handle: { readFile: async () => Buffer.from('data'), close }, mimeType: 'test/mime'
  }));
  const sendTextFn = vi.fn(async () => 'wamid.text');
  const uploadMediaFn = vi.fn(async () => 'media');
  const sendMediaFn = vi.fn(async (_to, _kind, _id, { filename }) => `wamid.${filename}`);
  const app = createApp({
    deduper: createDeduper(), internalToken: 'test-token',
    getConfigFn: () => ({ enabled: true }),
    getCredentialsFn: () => ({}),
    windowState: { isWithinWindow: () => true },
    openDeliveryFileFn, sendTextFn, uploadMediaFn, sendMediaFn, ...options
  });
  const send = (content, attachments) => request(app).post('/internal/send-attachments')
    .set('X-Internal-Token', 'test-token')
    .send({
      version: 1, c4_id: 1, channel: 'whatsapp-business', session_group: 'whatsapp-business',
      endpoint_id: `1555|type:dm|msg:${reply}`, content, attachments
    });
  return { send, close, openDeliveryFileFn, sendTextFn, uploadMediaFn, sendMediaFn };
}

describe('native WhatsApp attachments', () => {
  it('uses one image message with the body as the caption', async () => {
    const { send, sendTextFn, sendMediaFn, close } = setup();
    await send('Image caption', [image]).expect(200);
    expect(sendTextFn).not.toHaveBeenCalled();
    expect(sendMediaFn).toHaveBeenCalledExactlyOnceWith('1555', 'image', 'media', {
      caption: 'Image caption', filename: image.name, replyToWamid: reply, credentials: {}
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('sends ten documents in order with no text for an empty body', async () => {
    const { send, sendTextFn, uploadMediaFn, sendMediaFn } = setup();
    const attachments = Array.from({ length: 10 }, (_, index) => ({ ...file, name: `report-${index}.pdf` }));
    await send('', attachments).expect(200);
    expect(sendTextFn).not.toHaveBeenCalled();
    expect(sendMediaFn.mock.calls.map(call => call[3].filename)).toEqual(attachments.map(item => item.name));
    expect(uploadMediaFn.mock.calls.map(call => call[2])).toEqual(attachments.map(item => item.name));
    expect(sendMediaFn.mock.calls[1][3].replyToWamid).toBeUndefined();
  });

  it('sends long text before the media, with a reply only on the first send', async () => {
    const { send, sendTextFn, sendMediaFn, openDeliveryFileFn } = setup();
    const text = 'a'.repeat(1025);
    await send(text, [file]).expect(200);
    expect(sendTextFn).toHaveBeenCalledWith('1555', text, { credentials: {}, replyToWamid: reply });
    expect(openDeliveryFileFn.mock.invocationCallOrder[0]).toBeLessThan(sendTextFn.mock.invocationCallOrder[0]);
    expect(sendTextFn.mock.invocationCallOrder[0]).toBeLessThan(sendMediaFn.mock.invocationCallOrder[0]);
    expect(sendMediaFn.mock.calls[0][3]).toMatchObject({ caption: '', replyToWamid: undefined });
  });

  it('stops before any send when a later file fails preflight', async () => {
    const { send, openDeliveryFileFn, close, sendTextFn, uploadMediaFn } = setup();
    const original = openDeliveryFileFn.getMockImplementation();
    openDeliveryFileFn.mockImplementationOnce(original).mockRejectedValueOnce(new Error('outside allowed locations'));
    await send('a'.repeat(1025), [image, file]).expect(400);
    expect(sendTextFn).not.toHaveBeenCalled();
    expect(uploadMediaFn).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('reports already accepted attachments and stops after a provider rejection', async () => {
    const { send, sendMediaFn, uploadMediaFn, close } = setup();
    sendMediaFn.mockResolvedValueOnce('wamid.first').mockRejectedValueOnce(new Error('Meta refused'));
    const result = await send('', [image, file, file]).expect(502);
    expect(result.body.error.message).toContain('"image.png" (wamid.first)');
    expect(result.body.error.message).toContain('Retrying may duplicate');
    expect(uploadMediaFn).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(3);
  });

  it('rejects a closed window before opening files', async () => {
    const { send, openDeliveryFileFn } = setup({ windowState: { isWithinWindow: () => false } });
    const result = await send('', [file]).expect(400);
    expect(result.body.error.message).toMatch(/^outside_24h_window/);
    expect(openDeliveryFileFn).not.toHaveBeenCalled();
  });

  it.each([
    'relative.pdf', '/tmp//file.pdf', '/tmp/./file.pdf', '/tmp/../file.pdf',
    '/zylos/data/.c4-outbound/bad/report.pdf',
    `/zylos/data/.c4-outbound/${'0'.repeat(32)}/different.pdf`
  ])('rejects an invalid path before opening files (%s)', async filePath => {
    const { send, openDeliveryFileFn } = setup();
    await send('', [{ ...file, path: filePath }]).expect(400);
    expect(openDeliveryFileFn).not.toHaveBeenCalled();
  });
});
