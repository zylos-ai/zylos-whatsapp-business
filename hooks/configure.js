#!/usr/bin/env node
/**
 * Configure hook for zylos-whatsapp-business.
 *
 * Receives collected config values as stdin JSON and writes component-owned
 * config.json. Secrets are stored under credentials and are never logged.
 */

import fs from 'node:fs';
import {
  CONFIG_MODE,
  CONFIG_PATH,
  DEFAULT_CONFIG,
  mergeConfigWithDefaults
} from '../src/lib/config.js';
import { writeJsonAtomic } from '../src/lib/atomic-write.js';

function readStdin() {
  return new Promise((resolve, reject) => {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { input += chunk; });
    process.stdin.on('end', () => resolve(input));
    process.stdin.on('error', reject);
  });
}

function readExistingConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return mergeConfigWithDefaults(DEFAULT_CONFIG);
  const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return mergeConfigWithDefaults(parsed);
}

try {
  const raw = (await readStdin()).trim();
  if (!raw) {
    throw new Error('Expected stdin JSON object with collected config values');
  }

  const collected = JSON.parse(raw);
  if (!collected || Array.isArray(collected) || typeof collected !== 'object') {
    throw new Error('Configure input must be a JSON object');
  }

  const config = readExistingConfig();
  config.credentials = { ...DEFAULT_CONFIG.credentials, ...(config.credentials || {}) };

  const credentialMap = {
    WAB_PHONE_NUMBER_ID: 'phone_number_id',
    WAB_ACCESS_TOKEN: 'access_token',
    WAB_APP_SECRET: 'app_secret',
    WAB_VERIFY_TOKEN: 'verify_token',
    WAB_WABA_ID: 'waba_id'
  };

  for (const [name, value] of Object.entries(collected)) {
    if (value === undefined || value === null || value === '') continue;
    const normalized = String(value);
    if (credentialMap[name]) {
      config.credentials[credentialMap[name]] = normalized;
    } else if (name === 'WAB_GRAPH_VERSION') {
      config.graph_version = normalized;
    }
  }

  writeJsonAtomic(CONFIG_PATH, mergeConfigWithDefaults(config), CONFIG_MODE);
  console.log(`[configure] Config written to ${CONFIG_PATH}`);
} catch (err) {
  console.error(`[configure] ${err.message}`);
  process.exit(1);
}
