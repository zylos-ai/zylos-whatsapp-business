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

const LOG = '[whatsapp-business]';

let shuttingDown = false;
let config = null;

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
    return;
  }

  checkCredentialPresence();
  watchConfig(onConfigChange);

  // C2 mounts the localhost Express app and webhook/internal routes here.
  console.log(`${LOG} Lifecycle skeleton ready; HTTP server not mounted until C2.`);
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${LOG} Shutting down...`);
  stopWatching();
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

main().catch((err) => {
  console.error(`${LOG} Fatal error: ${err.message}`);
  shutdown(1);
});
