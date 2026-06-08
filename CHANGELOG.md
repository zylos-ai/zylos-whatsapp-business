# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

### Upgrade Notes

Initial release. For fresh installation:

```bash
zylos add whatsapp-business
```

No migration required.
