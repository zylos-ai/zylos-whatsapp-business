# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-11

### Fixed
- Read outbound message bodies from the command-line arguments supplied by C4.

## [0.1.0] - 2026-06-08

### Added
- Official WhatsApp Business Cloud API DM channel with Meta webhook ingress,
  raw-body HMAC verification, and GET verify-token handshake.
- C4 forwarding for text and media DMs with XML-safe envelopes, reply context,
  media file trailers, per-DM history, and DM access control.
- Outbound text, approved templates, image media, and document media through
  Graph API with a 24h customer-service window guard.
- Inbound image/document/audio/video media pull with size caps and 0600 saved
  files.
- Delivery/read status receipt logging and fire-and-forget mark-as-read
  receipts after the access gate.
- Read-only doctor diagnostics and local admin CLI for owner, DM policy,
  allowlist, window template, and mark-read settings.
- Cross-process config lock for service/admin config mutations.
- `media.inboundRetentionDays` (default 7) and `media.inboundMaxBytes`
  (default 256 MiB) — inbound media is cleaned by age and total-size quota at
  startup and after each save.

### Security (production-readiness review)
- `media/`, `logs/`, and the `.backup/` tree are created `0700` and
  chmod-repaired on install/upgrade; the `history/` directory is created `0700`
  by the runtime history store on first write/compact. (Previously umask-default
  0755 exposed directory listing of wa_ids / media ids to other local users.)
- Inbound media download follows redirects manually, re-validating each hop's
  host against the Meta allowlist before re-sending the bearer token, and fails
  closed off-allowlist (closes a bearer-token-exfil-on-redirect vector).
- Inbound media download enforces the size cap while streaming (content-length
  precheck + running byte counter) instead of after buffering the full body.
- The GET verify-token handshake compares fixed-length SHA-256 digests, removing
  a token-length timing side channel.
- The 24-hour window is opened only after the DM access gate passes, so a
  non-allowed sender can no longer open a conversation window.

### Changed (production-readiness review)
- A deliberate `enabled=false` now exits cleanly and PM2 parks the process as
  `waiting restart` (no relaunch/no errored state) via `stop_exit_codes:[0]`;
  re-enable with `enabled=true` then `pm2 start whatsapp-business`.
- The config-watcher reload debounce is driven by `debounceMs` (default 100 ms;
  explicit `0` reloads on every fs event).
- Message history is replayed line-by-line (no whole-file read) and compacted to
  a bounded per-wa_id set on startup and periodically, so the JSONL file no
  longer grows unbounded.
- Window-state persistence is debounced on the service path and flushed on
  graceful shutdown.
- `doctor` reports PM2 out/error log sizes and hints at `pm2-logrotate`
  (`max_size 10M`) for log rotation.

### Upgrade Notes

Initial release. For fresh installation:

```bash
zylos add whatsapp-business
```

No migration required.
