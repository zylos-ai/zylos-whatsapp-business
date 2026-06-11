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
  // 0700 on the backup tree: copyFileSync preserves the source's 0600 on the
  // copied config.json, but the timestamped dirs would otherwise be 0755 and
  // expose backup existence/names. mkdir mode is umask-masked, so chmod after.
  fs.mkdirSync(BACKUP_ROOT, { recursive: true, mode: 0o700 });
  fs.chmodSync(BACKUP_ROOT, 0o700);
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);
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
