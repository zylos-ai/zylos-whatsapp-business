import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVICE_NAME = 'whatsapp-business';

function loadVersion() {
  try {
    const packagePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');
    const parsed = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    return String(parsed.version || 'unknown');
  } catch {
    return 'unknown';
  }
}

export const VERSION = loadVersion();
