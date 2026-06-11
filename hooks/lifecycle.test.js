import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

let tempRoot;

function componentDir() {
  return path.join(tempRoot, 'zylos/components/whatsapp-business');
}

function configPath() {
  return path.join(componentDir(), 'config.json');
}

function runHook(script, { input } = {}) {
  return spawnSync(process.execPath, [path.join(repoRoot, 'hooks', script)], {
    cwd: repoRoot,
    env: { ...process.env, HOME: tempRoot },
    input,
    encoding: 'utf8'
  });
}

function readConfig() {
  return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
}

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-hooks-'));
});

afterEach(() => {
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('configure hook', () => {
  it('merges stdin values into credentials and writes config as 0600', () => {
    const result = runHook('configure.js', {
      input: JSON.stringify({
        WAB_PHONE_NUMBER_ID: 'phone-1',
        WAB_ACCESS_TOKEN: 'token-1',
        WAB_APP_SECRET: 'secret-1',
        WAB_VERIFY_TOKEN: 'verify-1',
        WAB_WABA_ID: 'waba-1',
        WAB_GRAPH_VERSION: 'v22.0'
      })
    });

    expect(result.status, result.stderr).toBe(0);
    expect(readConfig()).toMatchObject({
      port: 3987,
      graph_version: 'v22.0',
      credentials: {
        phone_number_id: 'phone-1',
        access_token: 'token-1',
        app_secret: 'secret-1',
        verify_token: 'verify-1',
        waba_id: 'waba-1'
      }
    });
    expect(modeOf(configPath())).toBe(0o600);
  });
});

describe('post-install hook', () => {
  it('creates data directories and default config idempotently', () => {
    const first = runHook('post-install.js');
    expect(first.status, first.stderr).toBe(0);
    expect(fs.existsSync(path.join(componentDir(), 'media'))).toBe(true);
    expect(fs.existsSync(path.join(componentDir(), 'logs'))).toBe(true);
    // VS1: data dir + subdirs must be 0700 (hold secret config + wa_ids + media).
    expect(modeOf(componentDir())).toBe(0o700);
    expect(modeOf(path.join(componentDir(), 'media'))).toBe(0o700);
    expect(modeOf(path.join(componentDir(), 'logs'))).toBe(0o700);
    expect(readConfig()).toMatchObject({
      enabled: true,
      port: 3987,
      graph_version: 'v21.0'
    });
    expect(modeOf(configPath())).toBe(0o600);

    const existing = readConfig();
    existing.credentials.phone_number_id = 'keep-me';
    fs.writeFileSync(configPath(), JSON.stringify(existing, null, 2), { mode: 0o600 });

    const second = runHook('post-install.js');
    expect(second.status, second.stderr).toBe(0);
    expect(readConfig().credentials.phone_number_id).toBe('keep-me');
    expect(modeOf(configPath())).toBe(0o600);
  });
});

describe('post-upgrade hook', () => {
  it('does not rewrite config when no migration is needed', () => {
    const install = runHook('post-install.js');
    expect(install.status, install.stderr).toBe(0);

    const oldTime = new Date('2026-01-01T00:00:00.000Z');
    fs.utimesSync(configPath(), oldTime, oldTime);
    const before = fs.statSync(configPath()).mtimeMs;

    const upgrade = runHook('post-upgrade.js');
    expect(upgrade.status, upgrade.stderr).toBe(0);

    expect(fs.statSync(configPath()).mtimeMs).toBe(before);
    expect(modeOf(configPath())).toBe(0o600);
  });

  it('repairs a loose (0755) data dir to 0700 on upgrade', () => {
    const install = runHook('post-install.js');
    expect(install.status, install.stderr).toBe(0);
    // Simulate a pre-fix install whose dirs were created world-traversable.
    fs.chmodSync(componentDir(), 0o755);
    fs.chmodSync(path.join(componentDir(), 'media'), 0o755);
    expect(modeOf(componentDir())).toBe(0o755);

    const upgrade = runHook('post-upgrade.js');
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(modeOf(componentDir())).toBe(0o700);
    expect(modeOf(path.join(componentDir(), 'media'))).toBe(0o700);
  });
});

describe('PM2 ecosystem config', () => {
  it('parks clean disabled exits instead of autorestarting them', () => {
    const ecosystem = require(path.join(repoRoot, 'ecosystem.config.cjs'));
    const app = ecosystem.apps.find(entry => entry.name === 'zylos-whatsapp-business');

    expect(app).toBeTruthy();
    expect(app.autorestart).toBe(true);
    expect(app.stop_exit_codes).toEqual([0]);
  });
});
