<p align="center">
  <img src="./assets/logo.png" alt="Zylos" height="120">
</p>

<h1 align="center">zylos-whatsapp-business</h1>

<p align="center">
  Official WhatsApp Business Platform (Cloud API) channel for Zylos agents
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen.svg" alt="Node.js"></a>
  <a href="https://discord.gg/GS2J39EGff"><img src="https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="https://x.com/ZylosAI"><img src="https://img.shields.io/badge/X-follow-000000?logo=x&logoColor=white" alt="X"></a>
  <a href="https://zylos.ai"><img src="https://img.shields.io/badge/website-zylos.ai-blue" alt="Website"></a>
  <a href="https://coco.xyz"><img src="https://img.shields.io/badge/Built%20by-Coco-orange" alt="Built by Coco"></a>
</p>

---

`zylos-whatsapp-business` is the official WhatsApp Business Cloud API channel for Zylos agents. It is separate from the Baileys-based WhatsApp channel and is built for Meta Cloud API webhooks plus Graph API outbound sends.

## Features

- Verified Meta webhook ingress with raw-body `X-Hub-Signature-256` HMAC validation.
- 1:1 WhatsApp Business DM forwarding into C4 with quoted-message context and XML-safe envelopes.
- DM access control with owner auto-bind, owner/allowlist/open policies, and admin CLI management.
- Outbound text, approved templates, image media, and document media through the Cloud API.
- 24h customer-service window tracking with deterministic fallback/failure behavior.
- Inbound image/document/audio/video pull with size caps and saved file trailers.
- Delivery/read status receipt logging, including prominent failed-receipt logs.
- Fire-and-forget mark-as-read receipts after the access gate.
- Read-only doctor diagnostics and masked admin config display.

## Install

```bash
zylos add whatsapp-business
```

Or manually:

```bash
cd ~/zylos/.claude/skills
git clone https://github.com/zylos-ai/zylos-whatsapp-business.git whatsapp-business
cd whatsapp-business
npm install
```

## Setup

1. Configure credentials:

```bash
zylos configure whatsapp-business
```

Required values:

- `WAB_PHONE_NUMBER_ID`
- `WAB_ACCESS_TOKEN`
- `WAB_APP_SECRET`
- `WAB_VERIFY_TOKEN`

Optional values:

- `WAB_WABA_ID`
- `WAB_GRAPH_VERSION`

2. Register the webhook URL in the Meta App dashboard:

```text
https://<your-domain>/whatsapp-business/webhook
```

Use the configured `WAB_VERIFY_TOKEN` for Meta's verification handshake.

3. Subscribe the WABA to the `messages` field.

4. Start or restart the service:

```bash
pm2 restart zylos-whatsapp-business
```

## Diagnostics

Run the read-only doctor:

```bash
node scripts/doctor.js
```

The doctor prints credential presence only, never secret values. It also probes the Graph phone-number endpoint with the configured token, prints the expected webhook URL, and reminds you to register the verify token and subscribe to `messages`.

## Admin

All admin mutations write through the component config lock.

```bash
node scripts/admin.js show
node scripts/admin.js set-owner 15551234567 "Ada Lovelace"
node scripts/admin.js set-dm-policy allowlist
node scripts/admin.js add-dm-allow 16660000000
node scripts/admin.js remove-dm-allow 16660000000
node scripts/admin.js list-dm-allow
node scripts/admin.js set-window-template default_followup en_US
node scripts/admin.js clear-window-template
node scripts/admin.js set-mark-read true
```

## Outbound Grammar

C4 calls `scripts/send.js` with the WhatsApp endpoint from inbound messages.

Send attachments per the comm-bridge rules. WhatsApp sends one attachment per
message in the requested order. A body of up to 1024 characters becomes the
first attachment's caption. Longer bodies are sent before the attachments.
If a batch fails after Meta accepts some messages, the error identifies those
messages. Repeating the batch may send them again.

```text
plain text
[TEMPLATE:hello_world:en_US] {"1":"Ada"}
[MEDIA:image] /path/to/image.png
[MEDIA:file] /path/to/report.pdf
[SKIP]
```

## Built by Coco

Zylos is the open-source core of [Coco](https://coco.xyz/) — the AI employee platform.

## License

[MIT](./LICENSE)
