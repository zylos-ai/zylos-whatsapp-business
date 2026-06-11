import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJsonAtomic } from './atomic-write.js';

let tempRoot;

function makeHome() {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-config-'));
  process.env.HOME = tempRoot;
  return tempRoot;
}

async function importConfig() {
  vi.resetModules();
  return import('./config.js');
}

function modeOf(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function runNodeEval(source, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`node exited ${code}: ${stderr}`));
    });
  });
}

beforeEach(() => {
  makeHome();
  delete process.env.WAB_PHONE_NUMBER_ID;
  delete process.env.WAB_ACCESS_TOKEN;
  delete process.env.WAB_APP_SECRET;
  delete process.env.WAB_VERIFY_TOKEN;
  delete process.env.WAB_WABA_ID;
  delete process.env.WAB_GRAPH_VERSION;
});

afterEach(() => {
  delete process.env.WAB_PHONE_NUMBER_ID;
  delete process.env.WAB_ACCESS_TOKEN;
  delete process.env.WAB_APP_SECRET;
  delete process.env.WAB_VERIFY_TOKEN;
  delete process.env.WAB_WABA_ID;
  delete process.env.WAB_GRAPH_VERSION;
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('writeJsonAtomic', () => {
  it('writes complete JSON with 0600 mode', () => {
    const filePath = path.join(tempRoot, 'nested/config.json');

    writeJsonAtomic(filePath, { enabled: true }, 0o600);

    expect(JSON.parse(fs.readFileSync(filePath, 'utf8'))).toEqual({ enabled: true });
    expect(modeOf(filePath)).toBe(0o600);
  });
});

describe('config defaults and credentials', () => {
  it('deep-merges defaults without adding a group axis', async () => {
    const { mergeConfigWithDefaults } = await importConfig();

    const merged = mergeConfigWithDefaults({
      credentials: { phone_number_id: '123' },
      window: { track: false },
      message: {}
    });

    expect(merged.credentials.phone_number_id).toBe('123');
    expect(merged.credentials.access_token).toBe('');
    expect(merged.markReadOnInbound).toBe(true);
    expect(merged.window.track).toBe(false);
    expect(merged.window.defaultTemplateLang).toBe('en_US');
    expect(merged.message.context_messages).toBe(10);
    expect(merged.media.inboundRetentionDays).toBe(7);
    expect(merged.media.inboundMaxBytes).toBe(256 * 1024 * 1024);
    expect(merged).not.toHaveProperty('groupPolicy');
    expect(merged).not.toHaveProperty('groups');
  });

  it('normalizes inbound media retention controls', async () => {
    const { mergeConfigWithDefaults } = await importConfig();

    expect(mergeConfigWithDefaults({
      media: { inboundRetentionDays: -1, inboundMaxBytes: 'bad' }
    }).media).toEqual({
      inboundRetentionDays: 0,
      inboundMaxBytes: 256 * 1024 * 1024
    });
    expect(mergeConfigWithDefaults({
      media: { inboundRetentionDays: '2', inboundMaxBytes: '1024' }
    }).media).toEqual({
      inboundRetentionDays: 2,
      inboundMaxBytes: 1024
    });
  });

  it('allows markReadOnInbound to be disabled explicitly', async () => {
    const { mergeConfigWithDefaults } = await importConfig();

    expect(mergeConfigWithDefaults({ markReadOnInbound: false }).markReadOnInbound).toBe(false);
  });

  it('normalizes config reload debounce from config', async () => {
    const { configReloadDebounceMs, mergeConfigWithDefaults } = await importConfig();

    expect(configReloadDebounceMs(mergeConfigWithDefaults({ debounceMs: 250 }))).toBe(250);
    expect(configReloadDebounceMs(mergeConfigWithDefaults({ debounceMs: -5 }))).toBe(0);
    expect(configReloadDebounceMs(mergeConfigWithDefaults({ debounceMs: 'bad' }))).toBe(100);
  });

  it('uses process.env as fallback for missing credential values', async () => {
    process.env.WAB_PHONE_NUMBER_ID = 'phone-1';
    process.env.WAB_ACCESS_TOKEN = 'token-1';
    process.env.WAB_APP_SECRET = 'secret-1';
    process.env.WAB_VERIFY_TOKEN = 'verify-1';
    process.env.WAB_WABA_ID = 'waba-1';
    process.env.WAB_GRAPH_VERSION = 'v22.0';

    const { CONFIG_PATH, getCredentials, saveConfig } = await importConfig();
    saveConfig({ credentials: {}, graph_version: '' });

    const credentials = getCredentials();
    expect(credentials).toEqual({
      phone_number_id: 'phone-1',
      access_token: 'token-1',
      app_secret: 'secret-1',
      verify_token: 'verify-1',
      waba_id: 'waba-1',
      graph_version: 'v22.0'
    });
    expect(modeOf(CONFIG_PATH)).toBe(0o600);
  });

  it('keeps configured graph_version ahead of env fallback', async () => {
    process.env.WAB_GRAPH_VERSION = 'v22.0';

    const { getCredentials, saveConfig } = await importConfig();
    saveConfig({ credentials: {}, graph_version: 'v21.0' });

    expect(getCredentials().graph_version).toBe('v21.0');
  });

  it('merges object saves with the current config under the lock', async () => {
    const { CONFIG_PATH, DEFAULT_CONFIG, saveConfig } = await importConfig();

    saveConfig({
      ...DEFAULT_CONFIG,
      credentials: { access_token: 'secret-token' },
      dmPolicy: 'owner'
    });
    saveConfig({ dmPolicy: 'open' });

    const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    expect(saved.credentials.access_token).toBe('secret-token');
    expect(saved.dmPolicy).toBe('open');
  });
});

describe('config lock', () => {
  it('serializes concurrent writers without losing updates', async () => {
    const { CONFIG_PATH, DEFAULT_CONFIG, saveConfig } = await importConfig();
    saveConfig(DEFAULT_CONFIG);
    const source = `
      import { saveConfig } from './src/lib/config.js';
      const value = process.env.WAB_TEST_VALUE;
      const delay = Number(process.env.WAB_TEST_DELAY || 0);
      const ok = saveConfig(current => {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
        const next = new Set(Array.isArray(current.dmAllowFrom) ? current.dmAllowFrom.map(String) : []);
        next.add(value);
        return { ...current, dmAllowFrom: [...next].sort() };
      });
      process.exit(ok ? 0 : 1);
    `;

    await Promise.all([
      runNodeEval(source, { HOME: tempRoot, WAB_TEST_VALUE: '1111', WAB_TEST_DELAY: '200' }),
      runNodeEval(source, { HOME: tempRoot, WAB_TEST_VALUE: '2222', WAB_TEST_DELAY: '0' })
    ]);

    expect(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).dmAllowFrom).toEqual(['1111', '2222']);
  });

  it('steals stale locks and writes the replacement config', async () => {
    const { CONFIG_LOCK_PATH, CONFIG_PATH, DEFAULT_CONFIG, saveConfig } = await importConfig();
    fs.mkdirSync(path.dirname(CONFIG_LOCK_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_LOCK_PATH, JSON.stringify({ pid: 999999, createdAt: 'old' }), { mode: 0o600 });
    const old = new Date(Date.now() - 30000);
    fs.utimesSync(CONFIG_LOCK_PATH, old, old);

    expect(saveConfig({ ...DEFAULT_CONFIG, port: 3999 })).toBe(true);
    expect(fs.existsSync(CONFIG_LOCK_PATH)).toBe(false);
    expect(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).port).toBe(3999);
  });

  it('releases the lock when a save updater throws', async () => {
    const { CONFIG_LOCK_PATH, CONFIG_PATH, DEFAULT_CONFIG, saveConfig } = await importConfig();

    expect(saveConfig(() => {
      throw new Error('boom');
    })).toBe(false);
    expect(fs.existsSync(CONFIG_LOCK_PATH)).toBe(false);
    expect(saveConfig({ ...DEFAULT_CONFIG, port: 3998 })).toBe(true);
    expect(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).port).toBe(3998);
  });

  it('creates the config lock with 0600 permissions', async () => {
    const { CONFIG_LOCK_PATH, DEFAULT_CONFIG, saveConfig } = await importConfig();
    let mode;

    expect(saveConfig(current => {
      mode = modeOf(CONFIG_LOCK_PATH);
      return { ...current, ...DEFAULT_CONFIG, port: 3997 };
    })).toBe(true);

    expect(mode).toBe(0o600);
  });

  it('does not let a stolen-from holder release a newer lock', async () => {
    const { acquireConfigLock } = await importConfig();
    const lockPath = path.join(tempRoot, 'stolen.lock');
    const releaseA = acquireConfigLock({ lockPath, staleMs: 1, timeoutMs: 100 });
    const old = new Date(Date.now() - 30000);
    fs.utimesSync(lockPath, old, old);

    const releaseB = acquireConfigLock({ lockPath, staleMs: 1, timeoutMs: 100 });
    releaseA();
    expect(fs.existsSync(lockPath)).toBe(true);

    releaseB();
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});

describe('DM access gate', () => {
  it('auto-binds owner on first DM and persists the binding', async () => {
    const { CONFIG_PATH, DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: false, wa_id: '', name: '' },
      dmPolicy: 'owner'
    };

    const result = isAllowed(15551234567, 'Ada', { cfg });

    expect(result).toMatchObject({ allowed: true, reason: 'owner_auto_bound' });
    expect(cfg.owner).toEqual({ bound: true, wa_id: '15551234567', name: 'Ada' });
    expect(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).owner).toEqual(cfg.owner);
  });

  it('fails closed when owner auto-bind cannot be persisted', async () => {
    const { DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: false, wa_id: '', name: '' },
      dmPolicy: 'owner'
    };

    const result = isAllowed('15551234567', 'Ada', {
      cfg,
      saveConfigFn: () => false
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: 'owner_bind_failed'
    });
    expect(cfg.owner).toEqual({ bound: false, wa_id: '', name: '' });
  });

  it('allows bound owner and drops non-owner under owner policy', async () => {
    const { DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: true, wa_id: '15551234567', name: 'Ada' },
      dmPolicy: 'owner'
    };

    expect(isAllowed('15551234567', 'Ada', { cfg }).allowed).toBe(true);
    expect(isAllowed('16660000000', 'Bob', { cfg })).toMatchObject({
      allowed: false,
      policy: 'owner'
    });
  });

  it('allows owner plus allowlist under allowlist policy', async () => {
    const { DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: true, wa_id: '15551234567', name: 'Ada' },
      dmPolicy: 'allowlist',
      dmAllowFrom: [16660000000]
    };

    expect(isAllowed('15551234567', 'Ada', { cfg }).allowed).toBe(true);
    expect(isAllowed('16660000000', 'Bob', { cfg }).allowed).toBe(true);
    expect(isAllowed('17770000000', 'Eve', { cfg }).allowed).toBe(false);
  });

  it('allows all senders under open policy while owner still bypasses', async () => {
    const { DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: true, wa_id: '15551234567', name: 'Ada' },
      dmPolicy: 'open'
    };

    expect(isAllowed('15551234567', 'Ada', { cfg }).allowed).toBe(true);
    expect(isAllowed('16660000000', 'Bob', { cfg }).allowed).toBe(true);
  });

  it('treats unknown dmPolicy as owner', async () => {
    const { DEFAULT_CONFIG, isAllowed } = await importConfig();
    const cfg = {
      ...DEFAULT_CONFIG,
      owner: { bound: true, wa_id: '15551234567', name: 'Ada' },
      dmPolicy: 'surprise',
      dmAllowFrom: ['16660000000']
    };

    expect(isAllowed('16660000000', 'Bob', { cfg })).toMatchObject({
      allowed: false,
      policy: 'owner'
    });
  });
});

describe('watchConfig', () => {
  it('reloads on config file change and rename events', async () => {
    const { CONFIG_PATH, DEFAULT_CONFIG, stopWatching, watchConfig } = await importConfig();
    const seen = [];

    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    writeJsonAtomic(CONFIG_PATH, { ...DEFAULT_CONFIG, port: 3987 }, 0o600);

    watchConfig(config => {
      seen.push(config.port);
    });

    writeJsonAtomic(CONFIG_PATH, { ...DEFAULT_CONFIG, port: 3988 }, 0o600);
    await sleep(250);

    const replacement = `${CONFIG_PATH}.replacement`;
    fs.writeFileSync(replacement, JSON.stringify({ ...DEFAULT_CONFIG, port: 3989 }), { mode: 0o600 });
    fs.renameSync(replacement, CONFIG_PATH);
    await sleep(250);

    stopWatching();
    expect(seen).toContain(3988);
    expect(seen).toContain(3989);
  });
});
