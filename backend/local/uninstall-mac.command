#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME/Library/Application Support/StemForgeServer"
APP_BUNDLE="$HOME/Applications/StemForgeLauncher.app"

echo "[1/3] Arresto server locale..."
curl -s -X POST http://127.0.0.1:8000/api/shutdown >/dev/null 2>&1 || true
sleep 2
pkill -f "$BASE/app.py" >/dev/null 2>&1 || true

echo "[2/3] Rimozione protocollo stemforge:// e launcher..."
LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREG" ] && [ -d "$APP_BUNDLE" ]; then
  "$LSREG" -u "$APP_BUNDLE" >/dev/null 2>&1 || true
fi
rm -rf "$APP_BUNDLE"

echo "[3/3] Eliminazione server, ambiente Python e tutti i modelli AI..."
rm -rf "$BASE"
echo "[OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente."
