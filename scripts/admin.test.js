import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/lib/config.js';
import { maskedConfig, normalizeAdminWaId, runAdmin } from './admin.js';

function createHarness(initial = DEFAULT_CONFIG) {
  let config = structuredClone(initial);
  const output = [];
  const errors = [];
  const saveConfigFn = updater => {
    config = typeof updater === 'function' ? updater(structuredClone(config)) : updater;
    return true;
  };
  const deps = {
    getConfigFn: () => config,
    saveConfigFn,
    write: line => output.push(line),
    writeErr: line => errors.push(line)
  };
  return {
    deps,
    output,
    errors,
    get config() {
      return config;
    }
  };
}

describe('scripts/admin.js', () => {
  it('shows masked config without exposing credential values', async () => {
    const harness = createHarness({
      ...DEFAULT_CONFIG,
      credentials: {
        phone_number_id: 'phone-1',
        waba_id: 'waba-1',
        access_token: 'access-secret',
        app_secret: 'app-secret',
        verify_token: 'verify-secret'
      }
    });

    await expect(runAdmin(['show'], harness.deps)).resolves.toBe(0);
    const text = harness.output.join('\n');
    expect(text).toContain('"access_token": "[masked]"');
    expect(text).not.toContain('access-secret');
    expect(text).not.toContain('app-secret');
    expect(text).not.toContain('verify-secret');
  });

  it('sets owner and DM policy with validation', async () => {
    const harness = createHarness();

    await expect(runAdmin(['set-owner', '+15551234567', 'Ada', 'Lovelace'], harness.deps)).resolves.toBe(0);
    expect(harness.config.owner).toEqual({
      bound: true,
      wa_id: '15551234567',
      name: 'Ada Lovelace'
    });

    await expect(runAdmin(['set-dm-policy', 'allowlist'], harness.deps)).resolves.toBe(0);
    expect(harness.config.dmPolicy).toBe('allowlist');

    await expect(runAdmin(['set-dm-policy', 'group'], harness.deps)).resolves.toBe(1);
    expect(harness.errors.at(-1)).toContain('dmPolicy must be owner, allowlist, or open');
  });

  it('adds, removes, and lists allowlist entries', async () => {
    const harness = createHarness();

    await runAdmin(['add-dm-allow', '+15551234567'], harness.deps);
    await runAdmin(['add-dm-allow', '15551234567'], harness.deps);
    await runAdmin(['add-dm-allow', '16660000000'], harness.deps);
    expect(harness.config.dmAllowFrom).toEqual(['15551234567', '16660000000']);

    await runAdmin(['list-dm-allow'], harness.deps);
    expect(harness.output.slice(-2)).toEqual(['15551234567', '16660000000']);

    await runAdmin(['remove-dm-allow', '15551234567'], harness.deps);
    expect(harness.config.dmAllowFrom).toEqual(['16660000000']);
  });

  it('sets and clears window template and mark-read config', async () => {
    const harness = createHarness();

    await expect(runAdmin(['set-window-template', 'followup', 'en_GB'], harness.deps)).resolves.toBe(0);
    expect(harness.config.window).toMatchObject({
      defaultTemplate: 'followup',
      defaultTemplateLang: 'en_GB'
    });

    await expect(runAdmin(['clear-window-template'], harness.deps)).resolves.toBe(0);
    expect(harness.config.window).toMatchObject({
      defaultTemplate: '',
      defaultTemplateLang: 'en_US'
    });

    await expect(runAdmin(['set-mark-read', 'false'], harness.deps)).resolves.toBe(0);
    expect(harness.config.markReadOnInbound).toBe(false);
    await expect(runAdmin(['set-mark-read', 'maybe'], harness.deps)).resolves.toBe(1);
    expect(harness.errors.at(-1)).toContain('value must be true or false');
  });

  it('normalizes and validates wa_id input', () => {
    expect(normalizeAdminWaId('+1555')).toBe('1555');
    expect(maskedConfig({
      ...DEFAULT_CONFIG,
      credentials: { access_token: 'secret' }
    }).credentials.access_token).toBe('[masked]');
  });
});
