# Spec: Upgrade #1 — Two-Way Telegram Remote Control

## What & Why
Upgrade your Telegram bot from outbound-only briefings to a **two-way remote control** for Jarvis Hub using secure long-polling (`getUpdates`), so you can delegate tasks, check deadlines, run `/briefing`, `/lock`, and `/approve <id>` straight from Telegram without opening any extra app.

## Security
- Strictly locked to `chatId` stored in `~/.jarvis/telegram.json` (`0600`). Messages from any other `chat.id` are silently ignored.
- All normal prompts route through `handleUserPrompt()`, preserving `F7` approval gating.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/telegram-two-way-bot.md` exists.
- [x] **DC2:** `jarvis-hub/telegram_bot.mjs` implements `processTelegramUpdate()` and `startTelegramBotPoller()`.
- [x] **DC3:** `jarvis-hub/server.mjs` starts the poller automatically when configured and stops cleanly on `SIGTERM`.
- [x] **DC4:** `tests/test_jarvis_hub.mjs` verifies unauthorized chat blocking + authorized `/briefing` & `/tasks` & delegation, and `./scripts/install_launchagents.sh` deploys cleanly with `/health` HTTP 200.
