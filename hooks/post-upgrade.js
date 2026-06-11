#!/usr/bin/env node
/**
 * Post-upgrade hook for zylos-whatsapp-business.
 *
 * Migration only. The Zylos upgrade flow owns service restart.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CONFIG_MODE,
  CONFIG_PATH,
  DATA_DIR,
  mergeConfigWithDefaults
} from '../src/lib/config.js';
import { writeJsonAtomic } from '../src/lib/atomic-write.js';

function stableJson(value) {
  return JSON.stringify(value, null, 2);
}

try {
  console.log('[post-upgrade] Running whatsapp-business migrations...\n');

  // Repair the data-dir mode on every upgrade so a previously-loose (0755)
  // install is tightened to 0700 (see post-install rationale). Best-effort.
  for (const dir of [DATA_DIR, path.join(DATA_DIR, 'media'), path.join(DATA_DIR, 'logs')]) {
    if (fs.existsSync(dir)) {
      try { fs.chmodSync(dir, 0o700); } catch {}
    }
  }

  if (!fs.existsSync(CONFIG_PATH)) {
    console.log('No config file found, skipping migrations.');
    console.log('\n[post-upgrade] Complete!');
    process.exit(0);
  }

  const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const migrated = mergeConfigWithDefaults(parsed);

  if (stableJson(parsed) !== stableJson(migrated)) {
    writeJsonAtomic(CONFIG_PATH, migrated, CONFIG_MODE);
    console.log('Seeded missing default config keys.');
  } else {
    console.log('No config migrations needed.');
  }

  console.log('\n[post-upgrade] Complete!');
} catch (err) {
  console.error(`[post-upgrade] Migration failed: ${err.message}`);
  process.exit(1);
}
