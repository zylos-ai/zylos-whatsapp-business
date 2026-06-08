#!/usr/bin/env node
/**
 * Local admin CLI for zylos-whatsapp-business.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  getConfig,
  saveConfig
} from '../src/lib/config.js';

const DM_POLICIES = new Set(['owner', 'allowlist', 'open']);

function usageLines() {
  return [
    'Usage: admin.js <command> [args]',
    '',
    'Commands:',
    '  show',
    '  set-owner <waId> [name]',
    '  set-dm-policy <owner|allowlist|open>',
    '  add-dm-allow <waId>',
    '  remove-dm-allow <waId>',
    '  list-dm-allow',
    '  set-window-template <name> [lang]',
    '  clear-window-template',
    '  set-mark-read <true|false>',
    '  help'
  ];
}

function writeLines(lines, write) {
  for (const line of lines) write(line);
}

export function normalizeAdminWaId(value) {
  return String(value ?? '').trim().replace(/^\+/, '');
}

function requireWaId(value) {
  const waId = normalizeAdminWaId(value);
  if (!/^\d{3,20}$/.test(waId)) {
    throw new Error('waId must be 3-20 digits, with optional leading +');
  }
  return waId;
}

function parseBoolean(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error('value must be true or false');
}

function maskedCredentials(credentials = {}) {
  const masked = {};
  for (const [key, value] of Object.entries({ ...DEFAULT_CONFIG.credentials, ...credentials })) {
    masked[key] = value ? '[masked]' : '';
  }
  return masked;
}

export function maskedConfig(cfg = getConfig()) {
  return {
    ...cfg,
    credentials: maskedCredentials(cfg.credentials)
  };
}

function mutateConfig(updater, saveConfigFn = saveConfig) {
  if (!saveConfigFn(current => updater(current))) {
    throw new Error('failed to save config');
  }
}

export async function runAdmin(argv = process.argv.slice(2), {
  getConfigFn = getConfig,
  saveConfigFn = saveConfig,
  write = console.log,
  writeErr = console.error
} = {}) {
  const [command, ...args] = argv;

  try {
    switch (command || 'help') {
      case 'help':
        writeLines(usageLines(), write);
        return 0;

      case 'show':
        write(JSON.stringify(maskedConfig(getConfigFn()), null, 2));
        return 0;

      case 'set-owner': {
        if (args.length < 1) throw new Error('set-owner requires <waId> [name]');
        const waId = requireWaId(args[0]);
        const name = String(args.slice(1).join(' ') || waId);
        mutateConfig(current => ({
          ...current,
          owner: { bound: true, wa_id: waId, name }
        }), saveConfigFn);
        write(`Owner set to ${waId}`);
        return 0;
      }

      case 'set-dm-policy': {
        const policy = String(args[0] || '');
        if (!DM_POLICIES.has(policy)) throw new Error('dmPolicy must be owner, allowlist, or open');
        mutateConfig(current => ({ ...current, dmPolicy: policy }), saveConfigFn);
        write(`DM policy set to ${policy}`);
        return 0;
      }

      case 'add-dm-allow': {
        if (args.length !== 1) throw new Error('add-dm-allow requires <waId>');
        const waId = requireWaId(args[0]);
        mutateConfig(current => {
          const existing = new Set(Array.isArray(current.dmAllowFrom) ? current.dmAllowFrom.map(String) : []);
          existing.add(waId);
          return { ...current, dmAllowFrom: [...existing].sort() };
        }, saveConfigFn);
        write(`Allowed ${waId}`);
        return 0;
      }

      case 'remove-dm-allow': {
        if (args.length !== 1) throw new Error('remove-dm-allow requires <waId>');
        const waId = requireWaId(args[0]);
        mutateConfig(current => ({
          ...current,
          dmAllowFrom: (Array.isArray(current.dmAllowFrom) ? current.dmAllowFrom.map(String) : [])
            .filter(entry => entry !== waId)
        }), saveConfigFn);
        write(`Removed ${waId}`);
        return 0;
      }

      case 'list-dm-allow': {
        const cfg = getConfigFn();
        const list = Array.isArray(cfg.dmAllowFrom) ? cfg.dmAllowFrom.map(String) : [];
        if (!list.length) write('(empty)');
        else writeLines(list, write);
        return 0;
      }

      case 'set-window-template': {
        if (args.length < 1) throw new Error('set-window-template requires <name> [lang]');
        const name = String(args[0] || '').trim();
        const lang = String(args[1] || 'en_US').trim();
        if (!name) throw new Error('template name is required');
        if (!lang) throw new Error('template lang is required');
        mutateConfig(current => ({
          ...current,
          window: {
            ...(current.window || {}),
            defaultTemplate: name,
            defaultTemplateLang: lang
          }
        }), saveConfigFn);
        write(`Window template set to ${name}:${lang}`);
        return 0;
      }

      case 'clear-window-template':
        mutateConfig(current => ({
          ...current,
          window: {
            ...(current.window || {}),
            defaultTemplate: '',
            defaultTemplateLang: DEFAULT_CONFIG.window.defaultTemplateLang
          }
        }), saveConfigFn);
        write('Window template cleared');
        return 0;

      case 'set-mark-read': {
        if (args.length !== 1) throw new Error('set-mark-read requires <true|false>');
        const enabled = parseBoolean(args[0]);
        mutateConfig(current => ({ ...current, markReadOnInbound: enabled }), saveConfigFn);
        write(`markReadOnInbound set to ${enabled}`);
        return 0;
      }

      default:
        throw new Error(`unknown command: ${command}`);
    }
  } catch (err) {
    writeErr(`Error: ${err.message}`);
    return 1;
  }
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  runAdmin().then(code => process.exit(code));
}
