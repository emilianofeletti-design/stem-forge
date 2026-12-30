#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME/.local/share/stemforge-server"
DESKTOP_FILE="$HOME/.local/share/applications/stemforge-handler.desktop"

echo "[1/3] Arresto server locale..."
curl -s -X POST http://127.0.0.1:8000/api/shutdown >/dev/null 2>&1 || true
sleep 2
pkill -f "$BASE/app.py" >/dev/null 2>&1 || true

echo "[2/3] Rimozione protocollo stemforge://..."
rm -f "$DESKTOP_FILE"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo "[3/3] Eliminazione server, ambiente Python e tutti i modelli AI..."
rm -rf "$BASE"
echo "[OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente."
