# Spec: F10 — Gmail & WhatsApp Triage + Attachment File-to-AI Pipeline

## What & Why
Let Uday triage his **Gmail** and **WhatsApp** from his phone (voice or text), extract/read attachments (`.pdf`, `.docx`, `.txt`, `.md`), run them through Jarvis's **File-to-AI pipeline**, and return a concise summary or finished `.docx` deliverable to his phone — all at **₹0** using his already signed-in **Google Chrome** session (zero re-login, zero paid APIs, zero secret leaks), with all outbound sends strictly **approval-gated (`F7`)**.

## In Scope
1. **Gmail Triage (`jarvis-hub/comms_triage.mjs`):**
   - `gmail_inbox`: Open/reuse `mail.google.com` in signed-in Google Chrome (`Allow JavaScript from Apple Events`), extract recent/unread threads (`index`, `sender`, `subject`, `snippet`, `time`, `unread`, `hasAttachment`).
   - `gmail_read`: Open a thread by index or search query, extract message body text + attachment list, and optionally download attachments to `~/Downloads`.
2. **WhatsApp Triage (`jarvis-hub/comms_triage.mjs`):**
   - `whatsapp_chats`: Open/reuse `web.whatsapp.com` in signed-in Google Chrome, extract recent/unread chats (`chatName`, `lastMessage`, `time`, `unreadCount`).
   - `whatsapp_read`: Open a chat by name, extract recent messages + attachment filenames.
3. **Attachment File-to-AI Pipeline:**
   - `scan_attachments`: Scan `~/Downloads` (and `~/Documents`) for recent `.pdf`, `.docx`, `.txt`, `.md` files matching an optional query.
   - Chain seamlessly with existing Brain tools `read_document` and `write_deliverable` to summarize or complete assignment attachments and return the result/download link to the phone.
4. **Approval-Gated Replies (`F7`):**
   - `comms_draft` Brain tool creates an approval item (`gmail_send` or `whatsapp_send`) in `approvals` — **never** sends directly.
   - `ai_router.mjs` `executeApprovedPayload` executes the send in signed-in Chrome only after explicit user approval (button or voice `"approve <id>"`).
5. **Phone UI Quick Pills (`jarvis-hub/public/index.html`, `app.js`):**
   - Add one-tap `📬 Gmail` and `💬 WhatsApp` triage shortcuts in the Command/Chat panel.

## Out of Scope
- Paid Gmail OAuth app verification or Meta WhatsApp Business Cloud API.
- Unapproved autonomous email/WhatsApp sending or deleting.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/f10-gmail-whatsapp-triage.md` exists and defines scope + Done Criteria.
- [x] **DC2:** `jarvis-hub/comms_triage.mjs` implements `gmail_inbox`, `gmail_read`, `whatsapp_chats`, `whatsapp_read`, `scan_attachments`, and `sendApprovedCommsMessage` with clean fallback when a tab is not logged in.
- [x] **DC3:** `brain_engine.mjs` exposes `comms_triage` and `comms_draft`; `comms_draft` always queues into `approvals` and never sends directly; `ai_router.mjs` `executeApprovedPayload` supports `gmail_send` and `whatsapp_send`.
- [x] **DC4:** Attachment File-to-AI pipeline (`scan_attachments` -> `read_document` -> `write_deliverable`) reads a real document and writes a validated deliverable.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes all existing + new F10 tests, `./scripts/install_launchagents.sh` deploys cleanly, and `/health` returns HTTP 200.
