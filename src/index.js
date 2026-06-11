#!/usr/bin/env node
/**
 * zylos-whatsapp-business
 *
 * Official WhatsApp Business Platform (Cloud API) channel for Zylos agents.
 */

import {
  DATA_DIR,
  getConfig,
  getCredentials,
  hasRequiredCredentials,
  stopWatching,
  watchConfig
} from './lib/config.js';
import { createDeduper, startDedupPruneTimer } from './lib/dedup.js';
import { createHistoryStore } from './lib/history.js';
import { createInternalToken } from './lib/internal-token.js';
import { cleanupInboundMedia } from './lib/media.js';
import { createWindowStore } from './lib/window.js';
import { createApp } from './routes.js';
import http from 'node:http';

const LOG = '[whatsapp-business]';
const MAX_LISTEN_RETRIES = 5;

let shuttingDown = false;
let config = null;
let httpServer = null;
let dedupPruneTimer = null;
let windowStateStore = null;

function missingCredentialNames(credentials) {
  return [
    ['WAB_PHONE_NUMBER_ID', credentials.phone_number_id],
    ['WAB_ACCESS_TOKEN', credentials.access_token],
    ['WAB_APP_SECRET', credentials.app_secret],
    ['WAB_VERIFY_TOKEN', credentials.verify_token]
  ].filter(([, value]) => !value).map(([name]) => name);
}

function checkCredentialPresence() {
  const credentials = getCredentials();
  if (hasRequiredCredentials(credentials)) {
    console.log(`${LOG} Required credentials present.`);
    return;
  }

  const missing = missingCredentialNames(credentials);
  console.warn(`${LOG} Missing required credentials: ${missing.join(', ')}. Service will stay up for configuration.`);
}

function onConfigChange(newConfig) {
  config = newConfig;
  console.log(`${LOG} Config reloaded; enabled: ${config.enabled}`);
  checkCredentialPresence();
  if (!config.enabled) {
    console.log(`${LOG} Component disabled; stopping.`);
    shutdown(0);
  }
}

async function main() {
  console.log(`${LOG} Starting...`);
  console.log(`${LOG} Data directory: ${DATA_DIR}`);

  config = getConfig();
  console.log(`${LOG} Config loaded; enabled: ${config.enabled}; port: ${config.port}`);

  if (!config.enabled) {
    console.log(`${LOG} Component disabled in config, exiting.`);
    process.exit(0);
  }

  checkCredentialPresence();
  watchConfig(onConfigChange);

  const deduper = createDeduper();
  dedupPruneTimer = startDedupPruneTimer(deduper);
  const history = createHistoryStore();
  const replayedHistory = history.replay();
  console.log(`${LOG} Replayed ${replayedHistory} history entries.`);
  const mediaCleanup = cleanupInboundMedia({
    maxAgeMs: Math.max(0, Number(config.media?.inboundRetentionDays) || 0) * 24 * 60 * 60 * 1000,
    maxTotalBytes: Math.max(0, Number(config.media?.inboundMaxBytes) || 0)
  });
  if (mediaCleanup.removed > 0) {
    console.log(`${LOG} Cleaned ${mediaCleanup.removed} inbound media file(s).`);
  }
  const windowState = createWindowStore({ persistDebounceMs: config.debounceMs });
  windowStateStore = windowState;
  const replayedWindowEntries = windowState.load();
  console.log(`${LOG} Loaded ${replayedWindowEntries} active window entries.`);
  const internalToken = createInternalToken();
  const app = createApp({ deduper, history, windowState, internalToken });
  httpServer = http.createServer(app);

  await startServerWithRetry(config.port);
  console.log(`${LOG} HTTP server running on 127.0.0.1:${config.port}`);
}

async function startServerWithRetry(port, maxRetries = MAX_LISTEN_RETRIES) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (err) => {
          httpServer.off('error', onError);
          reject(err);
        };
        httpServer.once('error', onError);
        httpServer.listen(port, '127.0.0.1', () => {
          httpServer.off('error', onError);
          resolve();
        });
      });
      return;
    } catch (err) {
      if (err.code === 'EADDRINUSE' && attempt < maxRetries) {
        const delay = attempt * 1000;
        console.error(`${LOG} Port ${port} in use (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Failed to bind port ${port} after ${maxRetries} attempts`);
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${LOG} Shutting down...`);
  stopWatching();
  if (dedupPruneTimer) {
    clearInterval(dedupPruneTimer);
    dedupPruneTimer = null;
  }
  windowStateStore?.flush?.();

  const finish = () => process.exit(code);
  if (httpServer?.listening) {
    httpServer.close(finish);
    setTimeout(finish, 2000).unref();
  } else {
    finish();
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

main().catch((err) => {
  console.error(`${LOG} Fatal error: ${err.message}`);
  shutdown(1);
});
