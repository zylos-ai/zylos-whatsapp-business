import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collectDoctorOutput,
  credentialStatusLines,
  expectedWebhookUrl,
  logStatusLines,
  redactKnownSecrets
} from './doctor.js';

const credentials = {
  phone_number_id: 'phone-secret',
  waba_id: 'waba-secret',
  access_token: 'access-secret',
  app_secret: 'app-secret',
  verify_token: 'verify-secret',
  graph_version: 'v21.0'
};

const config = {
  enabled: true,
  port: 3987,
  webhook_path: '/whatsapp-business/webhook'
};

describe('scripts/doctor.js', () => {
  it('reports credential presence without printing secret values', async () => {
    const { code, output } = await collectDoctorOutput({
      getConfigFn: () => config,
      getCredentialsFn: () => credentials,
      probePhoneNumberFn: async () => true,
      env: { DOMAIN: 'example.com' }
    });
    const text = output.join('\n');

    expect(code).toBe(0);
    expect(text).toContain('phone_number_id (WAB_PHONE_NUMBER_ID): present (masked)');
    expect(text).toContain('access_token (WAB_ACCESS_TOKEN): present (masked)');
    expect(text).toContain('Graph token probe: reachable/auth-ok');
    expect(text).toContain('Expected webhook URL: https://example.com/whatsapp-business/webhook');
    expect(text).toContain('register the configured verify_token in Meta');
    expect(text).toContain('pm2 status zylos-whatsapp-business');
    expect(text).toContain('pm2-logrotate:max_size 10M');
    for (const secret of Object.values(credentials)) {
      if (secret !== 'v21.0') expect(text).not.toContain(secret);
    }
  });

  it('reports missing credentials and sanitized probe failures', async () => {
    const missingCredentials = {
      phone_number_id: '',
      waba_id: '',
      access_token: 'access-secret',
      app_secret: '',
      verify_token: '',
      graph_version: 'v21.0'
    };
    const { output } = await collectDoctorOutput({
      getConfigFn: () => config,
      getCredentialsFn: () => missingCredentials,
      probePhoneNumberFn: async () => {
        throw new Error('bad token access-secret');
      },
      env: {}
    });
    const text = output.join('\n');

    expect(text).toContain('phone_number_id (WAB_PHONE_NUMBER_ID): missing');
    expect(text).toContain('access_token (WAB_ACCESS_TOKEN): present (masked)');
    expect(text).toContain('Graph token probe: failed - bad token [redacted]');
    expect(text).not.toContain('access-secret');
  });

  it('builds webhook URLs and redacts known credentials', () => {
    expect(expectedWebhookUrl({ webhook_path: 'whatsapp-business/webhook' }, { DOMAIN: 'https://zylos.test/' }))
      .toBe('https://zylos.test/whatsapp-business/webhook');
    expect(redactKnownSecrets('token access-secret verify-secret', credentials))
      .toBe('token [redacted] [redacted]');
    expect(credentialStatusLines({ access_token: '' })).toContain('  - access_token (WAB_ACCESS_TOKEN): missing');
  });

  it('reports PM2 log growth warnings without reading log contents', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-doctor-logs-'));
    try {
      fs.writeFileSync(path.join(tempRoot, 'out.log'), Buffer.alloc(11));
      const lines = logStatusLines({ logDir: tempRoot, warnBytes: 10 });

      expect(lines[0]).toContain('out.log');
      expect(lines[0]).toContain('warning');
      expect(lines[1]).toContain('error.log');
      expect(lines[1]).toContain('ok');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
