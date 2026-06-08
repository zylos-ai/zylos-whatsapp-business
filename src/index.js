#!/usr/bin/env node
/**
 * zylos-whatsapp-business
 *
 * Official WhatsApp Business Platform (Cloud API) channel for Zylos agents
 */

import { getConfig, watchConfig, DATA_DIR } from './lib/config.js';

// Initialize
console.log(`[whatsapp-business] Starting...`);
console.log(`[whatsapp-business] Data directory: ${DATA_DIR}`);

// Load configuration
let config = getConfig();
console.log(`[whatsapp-business] Config loaded, enabled: ${config.enabled}`);

if (!config.enabled) {
  console.log(`[whatsapp-business] Component disabled in config, exiting.`);
  process.exit(0);
}

// Watch for config changes
watchConfig((newConfig) => {
  console.log(`[whatsapp-business] Config reloaded`);
  config = newConfig;
  if (!newConfig.enabled) {
    console.log(`[whatsapp-business] Component disabled, stopping...`);
    shutdown();
  }
});

// Main component logic
async function main() {
  // TODO: Implement your component logic here
  //
  // Communication components: set up platform SDK, listen for events, forward to C4
  // Capability components: start HTTP server or other service interface
  // Utility components: run task and exit (remove the keepalive below)

  console.log(`[whatsapp-business] Running`);
}

// Graceful shutdown
function shutdown() {
  console.log(`[whatsapp-business] Shutting down...`);
  // TODO: Close connections, stop listeners, cleanup
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Run
main().catch(err => {
  console.error(`[whatsapp-business] Fatal error:`, err);
  process.exit(1);
});
