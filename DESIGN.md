# zylos-whatsapp-business (WAB) — DESIGN (v1)

> Official WhatsApp Business Platform / Cloud API channel for Zylos. Inbound = HTTPS webhook; outbound = Graph REST. Structurally mirrors `zylos-ms-teams`. **v1 scope locked 2026-06-08** (see end).

## 0. Shape at a glance

| Aspect | WAB choice | ms-teams analogue |
|---|---|---|
| Inbound transport | HTTPS webhook (Caddy route → localhost Express) | webhook `/api/messages` |
| Outbound transport | Graph REST `POST .../messages` (Bearer) | Bot Connector / Graph REST |
| Inbound auth | `X-Hub-Signature-256` HMAC-SHA256 (fail-closed) + GET verify handshake | JWT middleware |
| C4-only contract | yes — only `/internal/*` localhost endpoints, no agent-callable channel HTTP | yes |
| Per-instance scope | exactly one `phone_number_id` (B2 model) | one bot registration |
| Conversation grain | 1:1 DM only (groups not supported by Cloud API — OQ-1) | DM + group + channel |

Skeleton to copy from ms-teams: `src/index.js` (service + handler), `src/routes.js` (webhook + `/internal/send`), `src/lib/config.js` (load/save/watch + access helpers), `graph.js` → `cloud-api.js` (REST client + token), `auth.js` → `signature.js` (HMAC verify), `html.js` → not needed (WhatsApp inbound is plain text), `scripts/send.js`, `SKILL.md`, hooks, `ecosystem.config.cjs`.

## 1. Config schema (`~/zylos/components/whatsapp-business/config.json`)

Single file, secrets + runtime together. `credentials` sub-object groups secrets for easy masking.

```jsonc
{
  "enabled": true,
  "port": 3987,                       // localhost Express port (verify no collision at C1)

  "credentials": {
    "phone_number_id": "",            // THIS instance's number (Graph path segment)
    "waba_id": "",                    // COCO-owned WABA the number is bound under (B2)
    "access_token": "",               // SENSITIVE — Bearer for Graph
    "app_secret": "",                 // SENSITIVE — for X-Hub-Signature-256 HMAC verify
    "verify_token": ""                // shared secret echoed in GET webhook handshake (sensitive)
  },
  "graph_version": "v21.0",
  "webhook_path": "/whatsapp-business/webhook",  // external; internal route served at "/webhook"

  "owner": { "bound": false, "wa_id": "", "name": "" },   // wa_id = E.164 phone (no '+')
  "dmPolicy": "owner",                // open | allowlist | owner  (pairing deferred to v1.1). TOFU: in 'owner' mode w/ no owner bound, the FIRST signed inbound (i.e. a real WA user, since delivery is HMAC-gated) auto-binds as owner — bind promptly after going live.
  "dmAllowFrom": [],
  "markReadOnInbound": true,
  "dmWelcomeMessage": "",              // RESERVED — not yet wired into runtime (no welcome send in v0.1.0)
  "dmDisabledMessage": "Sorry, I'm not available for messages right now.",  // RESERVED — not yet wired

  "window": {                         // 24h customer-service window
    "track": true,                    // NOTE: v0.1.0 always records/guards the window; the flag is surfaced in /health but does not yet disable tracking
    "defaultTemplate": "",
    "defaultTemplateLang": "en_US"
  },

  "media": {                          // inbound media retention (cleaned at startup + after each save)
    "inboundRetentionDays": 7,        // delete saved inbound media older than this (0 = no age limit)
    "inboundMaxBytes": 268435456      // evict oldest saved inbound media past this total (0 = no quota)
  },

  "message": { "context_messages": 10 },
  "debounceMs": 100                   // config-watcher reload debounce (ms) — coalesces atomic-save fs events; explicit 0 = reload per event
}
```

- `wa_id` (sender's E.164 phone, no `+`) is the stable per-user id (WhatsApp's `aadObjectId`); `String()`-normalize on both sides.
- `access_token` + `app_secret` + `verify_token` are `sensitive: true`. `phone_number_id`/`waba_id` are identifiers, not secrets.
- **Replace the scaffold's `config.js`** — port ms-teams patterns: `writeJsonAtomic` + `mergeConfigWithDefaults` + debounced watcher handling `change`+`rename` (the scaffold lacks atomic write + rename handling).

### SKILL.md `config.required`

```yaml
config:
  required:
    - name: WAB_PHONE_NUMBER_ID
      description: "WhatsApp Business phone number ID (this instance's number)"
    - name: WAB_ACCESS_TOKEN
      description: "Graph API access token for sending messages"
      sensitive: true
    - name: WAB_APP_SECRET
      description: "Meta App secret, verifies inbound webhook X-Hub-Signature-256"
      sensitive: true
    - name: WAB_VERIFY_TOKEN
      description: "Token echoed during the webhook GET verification handshake"
      sensitive: true
  optional:
    - name: WAB_WABA_ID
      description: "WhatsApp Business Account ID (B2 multi-tenant)"
    - name: WAB_GRAPH_VERSION
      description: "Graph API version (default v21.0)"
```

## 2. Webhook contract

One Express app on `127.0.0.1:<port>`, exposed via Caddy `path: /whatsapp-business/webhook`, `strip_prefix: /whatsapp-business`, internal route at `/webhook`. Meta requires HTTPS; Caddy terminates TLS.

### 2.1 GET — verification handshake
Meta calls `GET /webhook?hub.mode=subscribe&hub.verify_token=<x>&hub.challenge=<n>` on registration.
```
if hub.mode === 'subscribe' AND constantTimeEq(hub.verify_token, config.verify_token):
    respond 200, body = hub.challenge   (text/plain, echo verbatim)
else: respond 403
```

### 2.2 POST — inbound delivery
**Signature verification first, fail-closed.** WhatsApp signs the raw request body:
```
sig = req.header('X-Hub-Signature-256')          // "sha256=<hex>"
expected = 'sha256=' + HMAC_SHA256(app_secret, RAW_BODY_BYTES)
if !sig OR !timingSafeEqual(sig, expected):  respond 403, stop.
```
Critical: capture **raw body bytes** for the HMAC (`express.json({ verify })`) — re-serialized JSON won't match. Missing/invalid `app_secret` → reject all (fail-closed). Respond **200 immediately** after the signature check, then process async (Meta retries on non-2xx/slow).

### 2.3 Payload structure
```
body.entry[] → entry.changes[] → change.value
  value.metadata.phone_number_id   // MUST equal config phone_number_id (else drop — §7)
  value.contacts[].profile.name    // sender display name → username
  value.contacts[].wa_id           // sender phone id
  value.messages[]                 // inbound (absent on status-only callbacks)
  value.statuses[]                 // delivery/read receipts
```
Per message: `from`, `id` (wamid), `timestamp`, `type`, type-specific body. `context.id`/`context.from` present on a quoted reply → `<replying-to>` (§3).

### 2.4 Message types — v1 vs deferred

| Type | v1 | Handling |
|---|---|---|
| `text` | ✅ | body in `<current-message>` |
| `image`/`document`/`audio`/`video` | ✅ download | official-API pull via Graph `GET /<media-id>` → bytes → save → `---- file:` trailer (no SSRF surface) |
| `audio` (voice) | ✅ (transcription deferred, OQ-4) | |
| `button`/`interactive` replies | ✅ minimal | extract selected title/id as text |
| `reaction` | deferred | |
| `location`/`contacts`/`sticker` | deferred | log + skip `[unsupported: <type>]` |
| `statuses[]` (receipts) | partial | consume sent/delivered/read/failed; v1 logs only (don't forward as messages) |

**Self-loop guard:** WhatsApp doesn't echo bot outbound as inbound `messages[]` (only via `statuses[]`), so v0.1.0 relies on that platform behavior and does **not** add a defensive `from == own number` drop (a `from == phone_number_id` drop is a possible future hardening if Meta ever changes this). **Dedup** by wamid w/ TTL (Meta re-delivers on timeout); dedup runs pre-auth so retries are suppressed regardless of sender policy.

## 3. Inbound → C4 envelope

```
[WhatsApp DM] <username> said: <replying-to ...>...</replying-to><current-message>...</current-message> ---- file: <path>
```
- SOURCE=`WhatsApp`, TYPE=`DM`. `username` = contact profile name, **XML-escaped** (MUST), fallback to `wa_id`.
- Body in `<current-message>…</current-message>`; **all user text XML-escaped** at the formatter boundary.
- **Quote/reply:** on `context`, fetch quoted text from history by `context.id`, emit `<replying-to message-id="<context.id>" from-user-id="<context.from>">quoted</replying-to>` before `<current-message>` (empty body if not in history).
- C4 appends `---- reply via:` — the channel never adds it. Media `---- file:` trailer is last.

**Reply-via endpoint shape** (what `send.js` parses):
```
<wa_id>|type:dm|msg:<wamid>
```
C4 emits: `reply via: node ~/zylos/.claude/skills/comm-bridge/scripts/c4-send.js "whatsapp-business" "<wa_id>|type:dm|msg:<wamid>"`.

## 4. Outbound send (`scripts/send.js`)

Mirrors ms-teams `send.js`: parse endpoint → read internal token → POST `/internal/send` (the service owns the API client + window state + history; `send.js` never calls Graph directly).

### 4.1 Send grammar

| Input | Maps to Graph |
|---|---|
| plain text | `type:"text"`, chunked at ~4096; reply context on first chunk |
| `[MEDIA:image]<path>` | upload → media id → `type:"image"`, `image.id` |
| `[MEDIA:file]<path>` | → `type:"document"`, `document.id` (+ filename) |
| `[LINK]<url>` | _deferred (OQ-5, not in v0.1.0)_ — send a URL as plain text; WhatsApp auto-previews. No `[LINK]` marker is parsed. |
| reply/quote | if endpoint has `msg:<wamid>` → `context:{ message_id }` (native quoted reply) |
| `[SKIP]` | suppress + clear thinking |

WhatsApp renders **plain text only** — no markdown/HTML rendering; pass text through unmodified.

### 4.2 Media
**Upload-by-id** (robust, no public URL, no SSRF): `POST /<phone_number_id>/media` (multipart) → id → reference in message. Size caps before upload (~5MB img / ~16MB video-audio / ~100MB docs); sanitize filename. Link-by-URL deferred (OQ-5).

### 4.3 The 24h window guard (core WhatsApp-specific)
State: `lastInboundAt[wa_id]`, updated on every inbound, persisted to `DATA_DIR/window-state.json` (atomic, survives restart).
```
withinWindow = (now - lastInboundAt[wa_id]) < 24h
if withinWindow: send free-form normally.
else:
   if window.defaultTemplate set: send template, RECEIPT notes template used.
   else: FAIL (exit non-zero) — "outside 24h window; send approved template or wait for user"
```
Why it matters: **proactive/scheduled sends** (C5 waking the agent) will often land outside the window. Surface deterministically, never silently drop. Template send grammar so the agent can send explicitly: `[TEMPLATE:<name>:<lang>] {"1":"value","2":"value"}` → `template.components` positional params. (Template authoring/approval out of scope — OQ-2.)

## 5. `/internal/*` endpoints (C4-only)
Localhost-bound, guarded by `X-Internal-Token` (random per-process, `DATA_DIR/.internal-token` 0600).

| Endpoint | Purpose |
|---|---|
| `POST /internal/send` | text + reply; 24h guard + template fallback; record outgoing; `{ok, usedTemplate?, wamid?}` |
| `POST /internal/send-media` | upload-by-id + send; size/stat checks |
| `POST /internal/clear-thinking` | clear thinking/typing marker (OQ-7) |
| `GET /health` | status, service, version, hasCredentials, phone_number_id present, window-tracking on |

No agent-callable channel HTTP endpoints — agent reaches the channel only via C4 → `send.js` → `/internal/*`. `/webhook` is Meta-facing.

## 6. Lifecycle
PM2 `zylos-whatsapp-business`, `autorestart:true` + `stop_exit_codes:[0]` (a deliberate `enabled=false` exits 0 and PM2 parks it as `waiting restart` without relaunching — re-enable with `enabled=true` + `pm2 start`), `min_uptime:'10s'`, port-bind w/ bounded retry, graceful shutdown (watcher + dedup interval + debounced window-state flush + close). `media/`, `logs/`, and the `.backup/` tree are created `0700` and chmod-repaired by install/upgrade; `history/` is created/chmod'd `0700` by the runtime history store on first write/compact. Hooks idempotent/non-interactive: `configure` (stdin JSON → merge → atomic write), `post-install` (dirs + default config + next-steps: set creds, register webhook URL+verify_token in Meta, subscribe WABA to `messages` field), `pre-upgrade` (backup config+window-state), `post-upgrade` (migration + dir-mode repair, no restart). `preserve`: config.json, window-state.json, history, media, logs.

## 7. Routing-clean seam (critical)
The component exposes **one webhook** that parses the **standard Cloud API payload** and makes **no assumption about how it arrived**:
- **No-router:** Meta's per-number override points at this instance's Caddy URL.
- **Router:** a central router forwards the identical `entry/changes/value` JSON to this instance.

Keeping it clean: (1) handler keys off `value.metadata.phone_number_id` and drops non-matching numbers — the only routing decision, self-contained; (2) **no registration/subscription logic in the component** (binding/OTP/webhook-subscription are operator steps — contrast ms-teams which manages subscriptions in-process; WAB deliberately does not, since subscription is a shared WABA-level concern); (3) signature verifies against `app_secret` — routers must forward the **exact raw body** (HMAC over exact bytes), else need a shared secret (**OQ-8**). Identical code under both topologies; only knob = which URL Meta/router points at.

## 8. Slice plan (C1–C8)

| Slice | Delivers | Review |
|---|---|---|
| **C1 — Config + lifecycle skeleton** | port ms-teams `config.js` (atomic/watcher/merge/getCredentials); DEFAULT_CONFIG; hooks; ecosystem `min_uptime`; SKILL frontmatter + config.required | **Substantive** |
| **C2 — Webhook ingress + signature** | Express; GET handshake; POST raw-body + HMAC fail-closed; 200-then-async; parse; dedup; phone_number_id match-drop | **Substantive** |
| **C3 — Inbound → C4 envelope** | DM gate (owner auto-bind, dmPolicy, dmAllowFrom); escapeXml; `<current-message>` + `<replying-to>`; endpoint builder; quote; sendToC4; history + JSONL replay | **Substantive** |
| **C4 — Outbound text + window guard** | `send.js`; `/internal/send`; **24h window state + guard + template fallback**; record-outgoing | **Substantive** |
| **C5 — Media (pull + upload-by-id)** | media download (size caps, filename sanitize); `[MEDIA:...]` upload + `/internal/send-media` | **Substantive** |
| **C6 — Status receipts** | consume `statuses[]` (log sent/delivered/read; surface failed; no C4 forward) | solo |
| **C7 — Doctor + read receipt + health** | read-only doctor CLI; mark-as-read receipt after access gate; `/health` service/version polish | solo |
| **C8 — Admin CLI + docs** | `admin.js` (show/set-owner/set-dm-policy/allow-list/set-window-template/set-mark-read; config lock); README/SKILL/CHANGELOG | solo (partition the lock if hand-rolled) |

Deferred to v1.1+: voice transcription, reactions, pairing, link-by-URL media.

## v1 scope — LOCKED (Felix, 2026-06-08)
- **OQ-1 → DM-only, group axis REMOVED entirely** from the config schema (no inert `groupPolicy`/`groups` dead config — "don't keep tabs on what isn't there"). WAB is a pure 1:1 DM channel; access control is **single-axis** (`dmPolicy`/`dmAllowFrom`/`owner`).
- **OQ-2 → templates send-only** (send approved templates by name; authoring/approval done in Meta dashboard, out of scope).
- **OQ-3 → pairing DEFERRED to v1.1** (default `owner`/`allowlist` gates access for v1).
- **OQ-4 → media floor:** text + image + document (in & out); audio/video inbound *download* (transcription deferred); location/contacts/sticker logged-and-skipped.
- **OQ-5 → upload-by-id only** (no public-URL/link-mode in v1).
- **OQ-6 → no window-expiry hint** in the envelope.
- **OQ-7 → file-marker thinking indicator.**
- **OQ-8 → router-HMAC deferred** with the routing (Phase 0) decision; resolve with Local then.
