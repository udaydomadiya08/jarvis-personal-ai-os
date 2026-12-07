# Spec: Project JARVIS — Zero-Cost Personal AI Operating System

**Owner:** Personal AI OS User  
**Workspace:** `/Users/uday/Documents/projec extreme ultiamte autoomation`  
**Budget Target:** **₹0 / $0 strictly free** (no paid APIs, no vendor lock-in to Antigravity or any single LLM provider)  
**Verified Mac Hardware:** **Apple M1 · 8 GB RAM · 228 GiB SSD (~21 GiB currently free)**  
**Phone:** **Android (Samsung Galaxy M35)** — replace Bixby / always-listening `"Hey Jarvis"`  

---

## 1. Core Philosophy & What We Are Building
One unified, portable, zero-cost personal AI OS that survives even if any individual AI model, provider, or IDE disappears:
- **You speak once** from your Samsung M35 (or trigger remotely) → Jarvis plans, delegates across OpenClaw + Hermes, picks the best free model via OmniRoute, executes in browser/macOS/cloud, respects Class/Meeting silent modes, logs every action & output in your central dashboard, and updates your portable **Obsidian Second Brain**.
- **Strict Hardware Guardrail (8 GB RAM / ~21 GiB Free SSD):** Never download oversized local models or multi-GB media checkpoints onto the Mac SSD. Run only compact quantized local models + embeddings when disk headroom allows; route heavy reasoning, coding, image (`Qwen Image 2.1` / `ComfyUI`), and music (`ACE-Step 1.5`) workloads through **OmniRoute** & free hosted endpoints.

---

## 2. System Architecture (6 Core Layers)

1. **Universal Model Router (`OmniRoute`) + Hardware-Aware Local AI (`Ollama`)**
   - Hardware detector inspects RAM, architecture, and free disk space before recommending/pulling any Ollama model (enforcing a strict disk safety floor so macOS never fills up).
   - **OmniRoute** acts as the central OpenAI-compatible inference gateway combining local Ollama + free/no-auth/OAuth/free-tier cloud providers (including GLM-5.2/5.3, Llama, Qwen, DeepSeek, Duck.ai/free endpoints where supported), tracking latency, task suitability, and quota exhaustion with automatic failover while preserving context.
2. **Multi-Agent Execution (`OpenClaw 2026.5.22` + `Hermes Agent`)**
   - **OpenClaw** (`127.0.0.1:18789`): Primary coordinator, WhatsApp/Telegram channels, cron/heartbeat, browser control, Android node integration.
   - **Hermes Agent** (`~/.hermes`): Repaired & wired as specialized skill/task executor.
   - **OpenClaw Control Center** (`TianyiDataScience/openclaw-control-center`): Auditable local visibility & approval console.
3. **Permanent Second Brain (`Obsidian` Markdown Vault)**
   - Portable, human-readable Markdown vault (zero lock-in) with source, timestamp, tags, provenance, and deduplicated ingestion pipelines for:
     - YouTube (Watch Later / playlists / transcripts)
     - WhatsApp exports & attachments
     - LinkedIn saved posts & notes
     - Chrome bookmarks & selected reading
     - Google Keep / Notes, Gmail important threads, Drive docs, GitHub repos, ChatGPT exports, and voice memos.
   - Searchable via full-text + lightweight local/cloud RAG.
4. **Human-Like Chrome + Live Zoomable Mac Screen Control**
   - **OpenClaw Browser + Playwright / CDP**: Isolated agent browser by default; explicit, gated attach mode for signed-in Chrome sessions (`YouTube`, `LinkedIn`, `Gmail`, `Google Stitch`, `Dyad`, `Duck.ai`, `Arena`, `DesignArena`, `OpenDesign`).
   - **Live Zoomable Screen (`noVNC` + macOS Screen Sharing / optional `Sunshine`+`Moonlight`):** Embedded pinch-to-zoom screen stream inside the unified mobile web app.
5. **Android Mobile Jarvis (Samsung M35) + Central Dashboard (`jarvis-hub`)**
   - **Always-Listening & Bixby Replacement:** `openWakeWord` (`hey_jarvis.onnx`) / OpenClaw Android assistant entrypoint + Voicebox / local TTS & Whisper STT (plus WisprFlow Mac alternatives evaluated: `Voicebox`, `Whispering`, `VoiceInk`, `Handy`).
   - **Modes:** `Normal`, `Class` (completely silent, no TTS/audio alerts), `Meeting`, `Focus`, `Night` (autonomous overnight queue + morning briefing).
   - **Persistent Unified Log:** Every prompt, agent handoff, model/provider used, file produced, error, and output saved in one conversation UI (`"Jarvis, what happened while I was in class?"`).
   - **Approval Gate:** External writes (sending WhatsApp/Email, publishing, deleting) require voice/tap confirmation unless explicitly pre-authorized.
6. **Creative Studio & Free Cloud Infrastructure (`Oracle Cloud Always Free` + `Vercel` + `GitHub`)**
   - **Creative Studio Connectors:** `Voicebox` (voice/TTS), `Qwen Image 2.1` / `ComfyUI` / `Ideogram` (images via free hosted endpoints), `ACE-Step 1.5` (music), `Google Stitch` + `Dyad` → `GitHub` + `Vercel` free tier (app/site building). Research/outreach connectors (`Duck.ai`, `Arena`, `DesignArena`, `OpenDesign`, `Raphael AI`, `Apollo`, `Aside AI`, `Freebuff`) documented with honest free-tier limits.
   - **Oracle Cloud Always Free Bundle (`cloud-vps/`):** Hardened Podman/Docker deployment (`127.0.0.1` loopback OpenClaw + OmniRoute + Telegram + overnight cron + Tailscale + UFW firewall) so 24/7 jobs run even when the Mac is off.

---

## 3. Scope Boundaries (Honest Guardrails)
- **No false "unlimited" guarantees:** Free cloud tiers (Oracle Always Free, Vercel, GitHub, Ideogram, hosted GPUs) have real quotas and capacity limits; the system handles this via **automatic multi-provider fallback**, never assuming one endpoint is infinite.
- **Safety first:** Loopback-only bindings (`127.0.0.1`) + **Tailscale** private mesh; no public port `18789`; no secrets in repo/logs; human approval required for external sends/deletes.

---

## 4. Phased Implementation Plan

1. **Phase 1 — Foundation, Hardware Profiler & Model Router**
   - Repair/start **OpenClaw Gateway** (`127.0.0.1:18789`), check/repair **Hermes** (`~/.hermes`), build **Hardware Auto-Detector** (checks RAM/CPU/SSD free space before any download), install/configure **OmniRoute** + **Ollama** safe model selection, add Mac always-awake script & **Tailscale** setup.
2. **Phase 2 — `jarvis-hub` Dashboard, Modes & Persistent Log**
   - Unified mobile-first PWA (Voice input/TTS, Class/Meeting/Night modes, persistent `"what happened while I was away"` timeline, Approval Queue, OpenClaw Control Center link, **Live Zoomable noVNC Mac Screen**).
3. **Phase 3 — Obsidian Second Brain**
   - Create portable `~/JarvisVault` Markdown schema + deduplicating importers (Chrome bookmarks, YouTube playlists/transcripts, WhatsApp exports, Gmail/Notes/GitHub/LinkedIn) + lightweight search index.
4. **Phase 4 — Human-Like Chrome, YouTube & Action Bridges**
   - Playwright/CDP browser controller, macOS/YouTube voice actions, Email & WhatsApp read/triage + File-to-AI pipeline with strict Approval Gate.
5. **Phase 5 — Samsung M35 `"Hey Jarvis"` + Telegram + Creative Studio Connectors**
   - Android Bixby replacement / `openWakeWord` (`hey_jarvis.onnx`) setup, Telegram bot & overnight scheduler, Voicebox/Stitch/Dyad/Qwen-Image/ACE-Step connectors + WisprFlow alternatives benchmark.
6. **Phase 6 — Hardened Oracle Cloud Always Free Bundle (`cloud-vps/`)**
   - Podman/Docker Compose, UFW, Tailscale, OmniRoute + OpenClaw loopback config, encrypted Obsidian/state sync, and deploy verification checklist.
