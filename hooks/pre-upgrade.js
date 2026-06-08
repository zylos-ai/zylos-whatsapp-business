#!/usr/bin/env node
/**
 * Pre-upgrade hook for zylos-whatsapp-business.
 *
 * Backs up critical runtime state before the CLI syncs component files.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../src/lib/config.js';

const BACKUP_ROOT = path.join(DATA_DIR, '.backup');
const backupDir = path.join(BACKUP_ROOT, new Date().toISOString().replace(/[:.]/g, '-'));

function backupIfPresent(fileName) {
  const source = path.join(DATA_DIR, fileName);
  if (!fs.existsSync(source)) return false;
  fs.mkdirSync(backupDir, { recursive: true });
  fs.copyFileSync(source, path.join(backupDir, fileName));
  return true;
}

try {
  console.log('[pre-upgrade] Running whatsapp-business pre-upgrade backup...\n');
  const backedUp = [
    backupIfPresent('config.json'),
    backupIfPresent('window-state.json')
  ].filter(Boolean).length;

  if (backedUp > 0) {
    console.log(`Backed up ${backedUp} file(s) to ${backupDir}`);
  } else {
    console.log('No config/window state files found, skipping backup.');
  }
  console.log('\n[pre-upgrade] Checks passed, proceeding with upgrade.');
} catch (err) {
  console.error(`[pre-upgrade] Backup failed: ${err.message}`);
  process.exit(1);
}
