# Project JARVIS & FRIDAY — Security & Privacy Rules

See [CLAUDE.md](./CLAUDE.md) for the full mandatory security & privacy specification covering Laptop (`jarvis-hub`, `second-brain`, `scripts`), Mobile (`FRIDAY` Android Agent), and Cloud (`cloud-vps`, `docs`). Every session and PR MUST uphold:
- Zero exposed secrets (`0700`/`0600` permissions, `allowBackup="false"`, HTTPS-only outside `127.0.0.1`).
- Strict auth, rate limiting, `Origin` + `CSP frame-ancestors` enforcement on `jarvis-hub` and Cloudflare Worker webhooks.
- Prompt-injection defense across untrusted screen/email/WhatsApp/web inputs + mandatory approval for external sends, OTP/auth/payment apps, and destructive/power actions.
- Continuous host persistence audit (`scripts/mac_security_audit.mjs`).
