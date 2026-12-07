#!/usr/bin/env python3
"""Generate a local QR pairing page (~/.jarvis/pair-phone.html) for Samsung M35.

Reads ~/.jarvis/tunnel-url and ~/.jarvis/hub-token locally without logging secrets.
"""

from __future__ import annotations

import os
import subprocess
import webbrowser
from pathlib import Path

import qrcode
import qrcode.image.svg


def main() -> int:
    jarvis_dir = Path.home() / ".jarvis"
    url_file = jarvis_dir / "tunnel-url"
    token_file = jarvis_dir / "hub-token"

    if not url_file.exists():
        raise SystemExit("No tunnel URL found. Run ./scripts/tunnel.sh start first.")
    if not token_file.exists():
        raise SystemExit("No hub token found.")

    base_url = url_file.read_text(encoding="utf-8").strip()
    token = token_file.read_text(encoding="utf-8").strip()
    launcher_url = os.environ.get("JARVIS_LAUNCHER_URL", base_url)
    full_url = f"{launcher_url}?token={token}"

    img = qrcode.make(full_url, image_factory=qrcode.image.svg.SvgPathImage)
    svg_markup = img.to_string(encoding="unicode")

    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Scan to Open JARVIS on Samsung M35</title>
  <style>
    body {{
      margin: 0; min-height: 100vh; background: #090b10; color: #eef2ff;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
      display: flex; align-items: center; justify-content: center;
    }}
    .card {{
      background: #121622; border: 1px solid #263047; border-radius: 16px;
      padding: 28px; max-width: 420px; text-align: center;
    }}
    .qr {{
      background: #fff; padding: 16px; border-radius: 12px;
      display: inline-block; margin: 16px 0;
    }}
    .qr svg {{ width: 240px; height: 240px; display: block; }}
    p {{ color: #93a1c2; font-size: 14px; line-height: 1.5; }}
    code {{ color: #4f8cff; font-size: 12px; }}
  </style>
</head>
<body>
  <div class="card">
    <h2>Scan on Your Samsung M35</h2>
    <p>Point your phone camera at this QR code to open <strong>JARVIS OS</strong> already signed in over HTTPS.</p>
    <div class="qr">{svg_markup}</div>
    <p>Then in Android Chrome:<br/>1. Tap <strong>⋮ → Add to Home screen</strong><br/>2. Tap <strong>Hands-Free: ON</strong> and speak!</p>
    <code>Tunnel: {base_url}</code>
  </div>
</body>
</html>
"""
    out_file = jarvis_dir / "pair-phone.html"
    out_file.write_text(html, encoding="utf-8")
    os.chmod(out_file, 0o600)

    # Also copy signed-in URL to clipboard without printing token
    subprocess.run(["/usr/bin/pbcopy"], input=full_url, text=True, check=False)
    webbrowser.open(out_file.as_uri())
    print(f"Opened QR pairing page: {out_file} (URL also copied to clipboard)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
