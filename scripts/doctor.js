#!/usr/bin/env node
/**
 * Read-only diagnostics for zylos-whatsapp-business.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONFIG_PATH,
  DEFAULT_CONFIG,
  getConfig,
  getCredentials
} from '../src/lib/config.js';
import { SERVICE_NAME, VERSION } from '../src/lib/meta.js';
import { probePhoneNumber } from '../src/lib/cloud-api.js';

const CREDENTIAL_FIELDS = [
  ['phone_number_id', 'WAB_PHONE_NUMBER_ID'],
  ['waba_id', 'WAB_WABA_ID'],
  ['access_token', 'WAB_ACCESS_TOKEN'],
  ['app_secret', 'WAB_APP_SECRET'],
  ['verify_token', 'WAB_VERIFY_TOKEN'],
  ['graph_version', 'WAB_GRAPH_VERSION']
];

function lineWriter(output) {
  return line => output.push(line);
}

export function credentialStatusLines(credentials) {
  return CREDENTIAL_FIELDS.map(([field, envName]) => {
    const present = Boolean(String(credentials?.[field] || ''));
    return `  - ${field} (${envName}): ${present ? 'present (masked)' : 'missing'}`;
  });
}

export function redactKnownSecrets(value, credentials) {
  let text = String(value ?? '');
  for (const [field] of CREDENTIAL_FIELDS) {
    const secret = String(credentials?.[field] || '');
    if (secret && field !== 'graph_version') {
      text = text.replaceAll(secret, '[redacted]');
    }
  }
  return text;
}

export function expectedWebhookUrl(cfg, env = process.env) {
  const rawDomain = String(env.DOMAIN || '<your-domain>').replace(/\/+$/, '');
  const origin = rawDomain.startsWith('http://') || rawDomain.startsWith('https://')
    ? rawDomain
    : `https://${rawDomain}`;
  const webhookPath = String(cfg.webhook_path || DEFAULT_CONFIG.webhook_path);
  return `${origin}${webhookPath.startsWith('/') ? webhookPath : `/${webhookPath}`}`;
}

export async function runDoctor({
  getConfigFn = getConfig,
  getCredentialsFn = getCredentials,
  probePhoneNumberFn = probePhoneNumber,
  env = process.env,
  write = console.log
} = {}) {
  const cfg = getConfigFn();
  const credentials = getCredentialsFn();

  write(`${SERVICE_NAME} doctor v${VERSION}`);
  write(`Config: ${CONFIG_PATH}`);
  write(`Enabled: ${Boolean(cfg.enabled)}`);
  write(`Port: ${cfg.port || DEFAULT_CONFIG.port}`);
  write('');
  write('Credentials:');
  for (const line of credentialStatusLines(credentials)) {
    write(line);
  }
  write('');

  try {
    await probePhoneNumberFn({ credentials });
    write('Graph token probe: reachable/auth-ok');
  } catch (err) {
    write(`Graph token probe: failed - ${redactKnownSecrets(err.message || err, credentials)}`);
  }

  write('');
  write(`Expected webhook URL: ${expectedWebhookUrl(cfg, env)}`);
  write('Meta setup reminder: register the configured verify_token in Meta and subscribe to the messages field.');
  write('PM2 hint: check service state with `pm2 status zylos-whatsapp-business`.');
  return 0;
}

export async function main() {
  return runDoctor();
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  main().then(code => process.exit(code));
}

export function collectDoctorOutput(options = {}) {
  const output = [];
  return runDoctor({ ...options, write: lineWriter(output) }).then(code => ({ code, output }));
}
