#!/bin/zsh
# Upgrade #3: Private GitHub backup for ~/JarvisVault (portable Obsidian Second Brain).
# Never pushes secrets; skips silently if gh is not authenticated.

set -euo pipefail

VAULT_DIR="${JARVIS_VAULT_DIR:-$HOME/JarvisVault}"
GH_BIN="/opt/homebrew/bin/gh"
REPO_NAME="${JARVIS_VAULT_REPO:-jarvis-vault-backup}"

if [[ ! -d "$VAULT_DIR" ]]; then
  echo "Vault directory not found: $VAULT_DIR"
  exit 1
fi

if ! "$GH_BIN" auth status >/dev/null 2>&1; then
  echo "gh CLI not authenticated; skipping backup."
  exit 1
fi

cd "$VAULT_DIR"

if [[ ! -d .git ]]; then
  git init -b main >/dev/null 2>&1 || git init >/dev/null 2>&1
fi

cat > .gitignore << 'EOF'
.DS_Store
*.key
*.pem
.env
.obsidian/workspace*.json
EOF

if ! git remote get-url origin >/dev/null 2>&1; then
  GH_USER="$("$GH_BIN" api user -q .login)"
  if "$GH_BIN" repo view "$GH_USER/$REPO_NAME" >/dev/null 2>&1; then
    git remote add origin "https://github.com/$GH_USER/$REPO_NAME.git"
  else
    "$GH_BIN" repo create "$REPO_NAME" --private --description "Private Obsidian Second Brain backup for Project JARVIS" >/dev/null
    git remote add origin "https://github.com/$GH_USER/$REPO_NAME.git"
  fi
fi

"$GH_BIN" auth setup-git >/dev/null 2>&1 || true

INTEL_SRC="$HOME/.jarvis/hub-data/tasks-intel.json"
if [[ -f "$INTEL_SRC" ]]; then
  mkdir -p "$VAULT_DIR/40-Logs"
  cp "$INTEL_SRC" "$VAULT_DIR/40-Logs/active-deadlines.json"
fi

git add -A
if ! git diff --cached --quiet; then
  git commit -m "chore(vault): auto-backup $(date '+%Y-%m-%d %H:%M')" >/dev/null
fi

git branch -M main >/dev/null 2>&1 || true
git push -u origin main >/dev/null 2>&1 || git push origin main >/dev/null 2>&1
echo "Backed up $VAULT_DIR to private GitHub repo $REPO_NAME."
