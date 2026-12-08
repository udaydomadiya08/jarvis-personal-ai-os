#!/usr/bin/env python3
"""
24/7 Android Termux WhatsApp Notification Relay for Project JARVIS.
Reads WhatsApp notifications via `termux-notification-list` (requires 1-time
Android Notification Access for Termux:API) and forwards them to the
24/7 Cloudflare Worker `/wa-notify` endpoint — works even when laptop is OFF.
"""

import hashlib
import json
import os
import subprocess
import time
import urllib.request

ENV_FILE = os.path.expanduser("~/.jarvis-phone.env")
SEEN_FILE = os.path.expanduser("~/.jarvis-wa-seen.json")
WA_PACKAGES = {"com.whatsapp", "com.whatsapp.w4b"}


def load_env(path):
    cfg = {}
    if not os.path.exists(path):
        return cfg
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            cfg[k.strip()] = v.strip().strip('"').strip("'")
    return cfg


def load_seen():
    if not os.path.exists(SEEN_FILE):
        return []
    try:
        with open(SEEN_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def save_seen(items):
    with open(SEEN_FILE, "w", encoding="utf-8") as f:
        json.dump(items[-300:], f)


def post_wa_notify(worker_url, secret, payload):
    url = worker_url.rstrip("/") + "/wa-notify"
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "x-wa-secret": secret},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return resp.status


def main():
    cfg = load_env(ENV_FILE)
    worker_url = os.environ.get("JARVIS_CF_WORKER_URL") or cfg.get("JARVIS_CF_WORKER_URL", "")
    secret = os.environ.get("JARVIS_CF_SECRET") or cfg.get("JARVIS_CF_SECRET", "")
    if not worker_url or not secret:
        print("Missing JARVIS_CF_WORKER_URL or JARVIS_CF_SECRET in ~/.jarvis-phone.env")
        raise SystemExit(1)

    seen = load_seen()
    seen_set = set(seen)
    print("Jarvis WhatsApp Notification Relay active (24/7).")

    while True:
        try:
            out = subprocess.check_output(
                ["termux-notification-list"], stderr=subprocess.DEVNULL, timeout=10
            ).decode("utf-8", errors="ignore")
            notes = json.loads(out or "[]")
            for n in notes:
                pkg = n.get("packageName", "")
                if pkg not in WA_PACKAGES:
                    continue
                title = str(n.get("title") or "").strip()
                content = str(n.get("content") or "").strip()
                if not content or "messages from" in content.lower() and "chats" in content.lower():
                    continue
                dedupe = hashlib.sha256(f"{title}|{content}".encode("utf-8")).hexdigest()[:16]
                if dedupe in seen_set:
                    continue
                is_group = (":" in title) or ("@" in title) or ("(" in title and "messages)" in title.lower())
                post_wa_notify(
                    worker_url,
                    secret,
                    {"sender": title, "text": content, "isGroup": is_group, "ts": int(time.time())},
                )
                seen_set.add(dedupe)
                seen.append(dedupe)
                save_seen(seen)
        except Exception:
            pass
        time.sleep(15)


if __name__ == "__main__":
    main()
