#!/usr/bin/env node
/**
 * Post-install hook for zylos-whatsapp-business.
 *
 * Idempotently prepares the data directory and seeds default config when absent.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CONFIG_MODE,
  CONFIG_PATH,
  DATA_DIR,
  DEFAULT_CONFIG,
  mergeConfigWithDefaults
} from '../src/lib/config.js';
import { writeJsonAtomic } from '../src/lib/atomic-write.js';

console.log('[post-install] Running whatsapp-business setup...\n');

console.log('Creating subdirectories...');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'media'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true });
console.log('  - media/');
console.log('  - logs/');

if (!fs.existsSync(CONFIG_PATH)) {
  console.log('\nCreating default config.json...');
  writeJsonAtomic(CONFIG_PATH, mergeConfigWithDefaults(DEFAULT_CONFIG), CONFIG_MODE);
  console.log('  - config.json created');
} else {
  console.log('\nConfig already exists, skipping.');
}

console.log('\n[post-install] Complete!');
console.log('\n========================================');
console.log('  WhatsApp Business Cloud API Setup');
console.log('========================================');
console.log('');
console.log('1. Configure credentials:');
console.log('   zylos configure whatsapp-business');
console.log('');
console.log('2. Register the webhook URL in your Meta App:');
console.log('   https://<your-domain>/whatsapp-business/webhook');
console.log('');
console.log('3. Use the configured verify_token for Meta webhook verification.');
console.log('');
console.log('4. Subscribe the WABA to the messages field.');
console.log('');
console.log('5. Start or restart the service:');
console.log('   pm2 restart zylos-whatsapp-business');
console.log('========================================');
