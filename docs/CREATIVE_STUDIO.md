# Creative Studio & Web Deploy Connectors (F12)

All connectors run at **₹0** and preserve the Mac's **>= 12 GB free SSD floor** by using lightweight local tools (`Kokoro TTS`, `ffmpeg`, `gh`) and pointing heavy GPU workloads (`ComfyUI`, `Qwen Image`, `ACE-Step`) at **free cloud/Colab or any remote GPU endpoint**.

## 1. Voiceover (`Voicebox` + Local `Kokoro am_fenrir`)
- **Local (Ready Now):** `http://127.0.0.1:8788/tts` (`am_fenrir` voice) saves `.wav` directly to `~/Documents/Jarvis-Creative/`.
- **Optional Voicebox:** Set `voicebox` endpoint in `~/.jarvis/creative-endpoints.json` via `POST /api/creative/endpoints`.

## 2. Short-Form Video (`FFmpeg` 9:16)
- **Ready Now:** `/opt/homebrew/bin/ffmpeg` combines generated voiceover + cover image into `1080x1920` `.mp4` clips in `~/Documents/Jarvis-Creative/`.

## 3. UI & App Prototyping (`Google Stitch` + `Dyad` -> `GitHub` / `Vercel`)
- **Google Stitch:** `https://stitch.withgoogle.com` — generate UI designs and export HTML/Tailwind.
- **Dyad:** Local AI app builder (`https://www.dyad.sh`) -> push repo with `/opt/homebrew/bin/gh` -> auto-deploy to **GitHub Pages** or **Vercel** (`npm i -g vercel && vercel --prod`).

## 4. Heavy GPU Media (`Qwen Image`, `ACE-Step`, `ComfyUI`)
- Run these on free Colab / Kaggle / any remote GPU host and register their URLs once via `POST /api/creative/endpoints`:
  ```json
  {
    "comfyui": "http://<rtx-ip>:8188",
    "qwenImage": "http://<rtx-ip>:7860",
    "acestep": "http://<rtx-ip>:7865"
  }
  ```
- Jarvis Brain (`creative_studio` tool) automatically dispatches prompts to those URLs without using Mac SSD/RAM.
