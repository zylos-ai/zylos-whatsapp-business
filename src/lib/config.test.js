import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    expect(merged.window.track).toBe(false);
    expect(merged.window.defaultTemplateLang).toBe('en_US');
    expect(merged.message.context_messages).toBe(10);
    expect(merged).not.toHaveProperty('groupPolicy');
    expect(merged).not.toHaveProperty('groups');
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
