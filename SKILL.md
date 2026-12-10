---
name: whatsapp-business
version: 0.1.0
description: >-
  Official WhatsApp Business Cloud API communication channel for Zylos agents.
  Use when replying to WhatsApp Business DMs, configuring Cloud API credentials,
  registering the Meta webhook, troubleshooting the WAB channel service, or
  sending outbound WhatsApp Business messages through C4. This component is
  separate from the Baileys-based whatsapp channel.
type: communication

c4:
  delivery: stdin
c4_capabilities:
  attachments: true

lifecycle:
  npm: true
  service:
    type: pm2
    name: zylos-whatsapp-business
    entry: src/index.js
  data_dir: ~/zylos/components/whatsapp-business
  hooks:
    configure: hooks/configure.js
    post-install: hooks/post-install.js
    pre-upgrade: hooks/pre-upgrade.js
    post-upgrade: hooks/post-upgrade.js
  preserve:
    - config.json
    - window-state.json
    - history
    - media/
    - logs/

upgrade:
  repo: zylos-ai/zylos-whatsapp-business
  branch: main

config:
  required:
    - name: WAB_PHONE_NUMBER_ID
      description: "WhatsApp Business phone number ID (this instance's number)"
    - name: WAB_ACCESS_TOKEN
      description: "Graph API access token for sending"
      sensitive: true
    - name: WAB_APP_SECRET
      description: "Meta App secret; verifies inbound X-Hub-Signature-256"
      sensitive: true
    - name: WAB_VERIFY_TOKEN
      description: "Token echoed in the webhook GET verification handshake"
      sensitive: true
  optional:
    - name: WAB_WABA_ID
      description: "WhatsApp Business Account ID (B2 multi-tenant)"
    - name: WAB_GRAPH_VERSION
      description: "Graph API version (default v21.0)"

http_routes:
  - path: /whatsapp-business/webhook
    type: reverse_proxy
    target: localhost:3987
    strip_prefix: /whatsapp-business
  - path: /whatsapp-business/health
    type: reverse_proxy
    target: localhost:3987
    strip_prefix: /whatsapp-business

dependencies:
  - comm-bridge
---

# WhatsApp Business

Official WhatsApp Business Cloud API channel for Zylos agents.

Send attachments per the comm-bridge rules.

## Configuration

Configuration is stored at `~/zylos/components/whatsapp-business/config.json`.
Run:

```bash
zylos configure whatsapp-business
```

## Webhook

Register this public webhook URL in the Meta App dashboard:

```text
https://<your-domain>/whatsapp-business/webhook
```

Use the configured `WAB_VERIFY_TOKEN` during Meta's verification handshake and
subscribe the WABA to the `messages` field.

## Service

```bash
pm2 status zylos-whatsapp-business
pm2 restart zylos-whatsapp-business
```

## Diagnostics

Run read-only diagnostics. Secret values are never printed.

```bash
node ~/zylos/.claude/skills/whatsapp-business/scripts/doctor.js
```

## Admin

Use the local admin CLI for DM policy and window-template changes. Mutations
are serialized through the component config lock.

```bash
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js show
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js set-owner 15551234567 "Ada Lovelace"
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js set-dm-policy allowlist
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js add-dm-allow 16660000000
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js list-dm-allow
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js set-window-template default_followup en_US
node ~/zylos/.claude/skills/whatsapp-business/scripts/admin.js set-mark-read true
```
