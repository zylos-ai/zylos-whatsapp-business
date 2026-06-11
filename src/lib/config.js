import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeJsonAtomic } from './atomic-write.js';

const HOME = process.env.HOME;

export const DATA_DIR = path.join(HOME, 'zylos/components/whatsapp-business');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const CONFIG_LOCK_PATH = path.join(DATA_DIR, '.config.lock');
export const CONFIG_MODE = 0o600;
export const CONFIG_LOCK_MODE = 0o600;
export const CONFIG_LOCK_STALE_MS = 10000;
export const CONFIG_LOCK_TIMEOUT_MS = 5000;

export const DEFAULT_CONFIG = {
  enabled: true,
  port: 3987,
  credentials: {
    phone_number_id: '',
    waba_id: '',
    access_token: '',
    app_secret: '',
    verify_token: ''
  },
  graph_version: 'v21.0',
  webhook_path: '/whatsapp-business/webhook',
  owner: {
    bound: false,
    wa_id: '',
    name: ''
  },
  dmPolicy: 'owner',
  dmAllowFrom: [],
  markReadOnInbound: true,
  dmWelcomeMessage: '',
  dmDisabledMessage: "Sorry, I'm not available for messages right now.",
  window: {
    track: true,
    defaultTemplate: '',
    defaultTemplateLang: 'en_US'
  },
  message: {
    context_messages: 10
  },
  media: {
    inboundRetentionDays: 7,
    inboundMaxBytes: 256 * 1024 * 1024
  },
  debounceMs: 100
};

let config = null;
let configWatcher = null;
let configReloadTimer = null;
let configWatcherActive = false;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return structuredClone(value);
}

function deepMerge(defaults, parsed) {
  const result = clone(defaults);
  if (!isPlainObject(parsed)) return result;

  for (const [key, value] of Object.entries(parsed)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], value);
    } else if (Array.isArray(value)) {
      result[key] = [...value];
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function sleepSync(ms) {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function readLockPid(lockPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const pid = Number(parsed.pid);
    return Number.isInteger(pid) ? pid : 0;
  } catch {
    return 0;
  }
}

function lockIsStale(lockPath, staleMs) {
  try {
    const stat = fs.statSync(lockPath);
    if (Date.now() - stat.mtimeMs > staleMs) return true;
    const pid = readLockPid(lockPath);
    return Boolean(pid && !isProcessAlive(pid));
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

export function acquireConfigLock({
  lockPath = CONFIG_LOCK_PATH,
  staleMs = CONFIG_LOCK_STALE_MS,
  timeoutMs = CONFIG_LOCK_TIMEOUT_MS,
  retryMs = 25
} = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (Date.now() <= deadline) {
    const lockToken = {
      pid: process.pid,
      createdAt: new Date().toISOString(),
      token: randomUUID()
    };
    try {
      const fd = fs.openSync(lockPath, 'wx', CONFIG_LOCK_MODE);
      try {
        fs.writeFileSync(fd, JSON.stringify(lockToken));
      } finally {
        fs.closeSync(fd);
      }
      fs.chmodSync(lockPath, CONFIG_LOCK_MODE);
      return () => {
        try {
          const currentToken = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
          if (
            currentToken?.pid !== lockToken.pid ||
            currentToken?.createdAt !== lockToken.createdAt ||
            currentToken?.token !== lockToken.token
          ) {
            return;
          }
          fs.unlinkSync(lockPath);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (lockIsStale(lockPath, staleMs)) {
        try {
          fs.unlinkSync(lockPath);
        } catch (unlinkErr) {
          if (unlinkErr.code !== 'ENOENT') throw unlinkErr;
        }
        continue;
      }
      attempt += 1;
      sleepSync(Math.min(250, retryMs * attempt));
    }
  }

  throw new Error(`Timed out waiting for config lock: ${lockPath}`);
}

function readConfigForWrite() {
  if (!fs.existsSync(CONFIG_PATH)) return mergeConfigWithDefaults();
  const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return mergeConfigWithDefaults(parsed);
}

export function mergeConfigWithDefaults(parsed = {}) {
  const merged = deepMerge(DEFAULT_CONFIG, parsed);
  merged.port = Number.isFinite(Number(merged.port)) ? Number(merged.port) : DEFAULT_CONFIG.port;
  merged.debounceMs = Number.isFinite(Number(merged.debounceMs))
    ? Math.max(0, Number(merged.debounceMs))
    : DEFAULT_CONFIG.debounceMs;
  merged.dmAllowFrom = Array.isArray(merged.dmAllowFrom) ? merged.dmAllowFrom.map(String) : [];
  merged.markReadOnInbound = merged.markReadOnInbound !== false;
  merged.owner = {
    ...DEFAULT_CONFIG.owner,
    ...(isPlainObject(merged.owner) ? merged.owner : {})
  };
  merged.owner.wa_id = String(merged.owner.wa_id || '');
  merged.owner.name = String(merged.owner.name || '');
  merged.owner.bound = Boolean(merged.owner.bound);
  merged.credentials = {
    ...DEFAULT_CONFIG.credentials,
    ...(isPlainObject(merged.credentials) ? merged.credentials : {})
  };
  merged.window = {
    ...DEFAULT_CONFIG.window,
    ...(isPlainObject(merged.window) ? merged.window : {})
  };
  merged.message = {
    ...DEFAULT_CONFIG.message,
    ...(isPlainObject(merged.message) ? merged.message : {})
  };
  merged.media = {
    ...DEFAULT_CONFIG.media,
    ...(isPlainObject(merged.media) ? merged.media : {})
  };
  merged.media.inboundRetentionDays = Number.isFinite(Number(merged.media.inboundRetentionDays))
    ? Math.max(0, Number(merged.media.inboundRetentionDays))
    : DEFAULT_CONFIG.media.inboundRetentionDays;
  merged.media.inboundMaxBytes = Number.isFinite(Number(merged.media.inboundMaxBytes))
    ? Math.max(0, Number(merged.media.inboundMaxBytes))
    : DEFAULT_CONFIG.media.inboundMaxBytes;
  return merged;
}

export function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      config = mergeConfigWithDefaults(parsed);
    } else {
      console.warn(`[whatsapp-business] Config file not found: ${CONFIG_PATH}`);
      config = mergeConfigWithDefaults();
    }
  } catch (err) {
    console.error(`[whatsapp-business] Failed to load config: ${err.message}`);
    config = mergeConfigWithDefaults();
  }
  return config;
}

export function getConfig() {
  if (!config) {
    loadConfig();
  }
  return config;
}

export function configReloadDebounceMs(cfg = config) {
  const value = Number(cfg?.debounceMs);
  return Number.isFinite(value) ? Math.max(0, value) : DEFAULT_CONFIG.debounceMs;
}

export function saveConfig(newConfig) {
  let release = null;
  try {
    release = acquireConfigLock();
    const current = readConfigForWrite();
    const nextConfig = typeof newConfig === 'function'
      ? newConfig(clone(current))
      : deepMerge(current, newConfig);
    const merged = mergeConfigWithDefaults(nextConfig);
    writeJsonAtomic(CONFIG_PATH, merged, CONFIG_MODE);
    config = merged;
    return true;
  } catch (err) {
    console.error(`[whatsapp-business] Failed to save config: ${err.message}`);
    return false;
  } finally {
    if (release) release();
  }
}

export function watchConfig(onChange) {
  stopWatching();

  const configDir = path.dirname(CONFIG_PATH);
  const configBase = path.basename(CONFIG_PATH);

  fs.mkdirSync(configDir, { recursive: true });

  const scheduleReload = () => {
    if (!configWatcherActive) return;
    if (configReloadTimer) clearTimeout(configReloadTimer);
    configReloadTimer = setTimeout(() => {
      configReloadTimer = null;
      if (!configWatcherActive || !fs.existsSync(CONFIG_PATH)) return;
      console.log('[whatsapp-business] Config file changed, reloading...');
      loadConfig();
      if (onChange) onChange(config);
    }, configReloadDebounceMs(config));
  };

  configWatcherActive = true;
  configWatcher = fs.watch(configDir, (eventType, filename) => {
    if (
      (eventType === 'change' || eventType === 'rename') &&
      filename &&
      String(filename) === configBase
    ) {
      scheduleReload();
    }
  });

  configWatcher.on('error', (err) => {
    console.warn(`[whatsapp-business] Config watcher error: ${err.message}`);
    stopWatching();
  });
}

export function stopWatching() {
  configWatcherActive = false;
  if (configReloadTimer) {
    clearTimeout(configReloadTimer);
    configReloadTimer = null;
  }
  if (configWatcher) {
    configWatcher.close();
    configWatcher = null;
  }
}

export function getCredentials() {
  const cfg = getConfig();
  const creds = cfg.credentials || {};
  return {
    phone_number_id: String(creds.phone_number_id || process.env.WAB_PHONE_NUMBER_ID || ''),
    access_token: String(creds.access_token || process.env.WAB_ACCESS_TOKEN || ''),
    app_secret: String(creds.app_secret || process.env.WAB_APP_SECRET || ''),
    verify_token: String(creds.verify_token || process.env.WAB_VERIFY_TOKEN || ''),
    waba_id: String(creds.waba_id || process.env.WAB_WABA_ID || ''),
    graph_version: String(cfg.graph_version || process.env.WAB_GRAPH_VERSION || DEFAULT_CONFIG.graph_version)
  };
}

export function hasRequiredCredentials(credentials = getCredentials()) {
  return Boolean(
    credentials.phone_number_id &&
    credentials.access_token &&
    credentials.app_secret &&
    credentials.verify_token
  );
}

export function normalizeWaId(value) {
  return String(value ?? '');
}

export function isOwnerWaId(waId, cfg = getConfig()) {
  const owner = cfg.owner || {};
  if (!owner.bound) return false;
  return normalizeWaId(owner.wa_id) === normalizeWaId(waId);
}

function normalizeDmPolicy(policy) {
  return ['owner', 'allowlist', 'open'].includes(policy) ? policy : 'owner';
}

export function isAllowed(waId, profileName = '', {
  cfg = getConfig(),
  saveConfigFn = saveConfig
} = {}) {
  cfg = cfg || mergeConfigWithDefaults();
  if (!isPlainObject(cfg.owner)) {
    cfg.owner = { ...DEFAULT_CONFIG.owner };
  }
  cfg.owner.wa_id = normalizeWaId(cfg.owner.wa_id);
  cfg.owner.name = String(cfg.owner.name || '');
  cfg.owner.bound = Boolean(cfg.owner.bound);
  const normalizedWaId = normalizeWaId(waId);
  if (!normalizedWaId) {
    return { allowed: false, policy: 'owner', ownerBound: false, reason: 'missing_wa_id' };
  }

  if (!cfg.owner?.bound) {
    const previousOwner = cfg.owner;
    if (!saveConfigFn(current => ({
      ...current,
      owner: {
        bound: true,
        wa_id: normalizedWaId,
        name: String(profileName || normalizedWaId)
      }
    }))) {
      cfg.owner = previousOwner;
      return { allowed: false, policy: normalizeDmPolicy(cfg.dmPolicy), ownerBound: false, reason: 'owner_bind_failed' };
    }

    cfg.owner = {
      bound: true,
      wa_id: normalizedWaId,
      name: String(profileName || normalizedWaId)
    };
    return { allowed: true, policy: normalizeDmPolicy(cfg.dmPolicy), ownerBound: true, reason: 'owner_auto_bound' };
  }

  if (isOwnerWaId(normalizedWaId, cfg)) {
    return { allowed: true, policy: normalizeDmPolicy(cfg.dmPolicy), ownerBound: true, reason: 'owner' };
  }

  const policy = normalizeDmPolicy(cfg.dmPolicy);
  if (policy === 'open') {
    return { allowed: true, policy, ownerBound: true, reason: 'open' };
  }

  if (policy === 'allowlist') {
    const allowFrom = Array.isArray(cfg.dmAllowFrom) ? cfg.dmAllowFrom.map(normalizeWaId) : [];
    if (allowFrom.includes(normalizedWaId)) {
      return { allowed: true, policy, ownerBound: true, reason: 'allowlist' };
    }
  }

  return { allowed: false, policy, ownerBound: true, reason: 'blocked' };
}
