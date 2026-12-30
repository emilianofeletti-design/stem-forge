#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  StemForge — Installazione Server AI Locale (macOS)"
echo "============================================================"
echo ""
echo "  - Nessun avvio automatico all'accensione del Mac"
echo "  - Si avvia solo cliccando 'Avvia Server Locale' sul sito"
echo "  - Si spegne da solo dopo 10 minuti di inattivita"
echo ""

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_BACKEND="$(cd "$SCRIPT_DIR/.." && pwd)"
BASE="$HOME/Library/Application Support/StemForgeServer"
APP_BUNDLE="$HOME/Applications/StemForgeLauncher.app"

if [ ! -f "$SRC_BACKEND/app.py" ]; then
  echo "[ERRORE] backend/app.py non trovato. Usa l'installer autonomo dalla pagina web di StemForge."
  exit 1
fi

PY_BIN=""
for candidate in python3.11 python3.12 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    if "$candidate" -c "import sys; raise SystemExit(0 if (3,10)<=sys.version_info[:2]<=(3,12) else 1)" >/dev/null 2>&1; then
      PY_BIN="$(command -v "$candidate")"
      break
    fi
  fi
done

if [ -z "$PY_BIN" ]; then
  echo "[ERRORE] Serve Python 3.11 o 3.12. Installalo con: brew install python@3.11"
  exit 1
fi

echo "[OK] Python compatibile trovato: $PY_BIN"

mkdir -p "$BASE/models" "$BASE/jobs" "$HOME/Applications"
cp "$SRC_BACKEND/app.py" "$BASE/app.py"

if [ -x "$BASE/.venv/bin/python" ]; then
  if ! "$BASE/.venv/bin/python" -c "import sys; raise SystemExit(0 if (3,10)<=sys.version_info[:2]<=(3,12) else 1)" >/dev/null 2>&1; then
    rm -rf "$BASE/.venv"
  fi
fi

if [ ! -x "$BASE/.venv/bin/python" ]; then
  echo "[INFO] Creazione ambiente virtuale Python..."
  "$PY_BIN" -m venv "$BASE/.venv"
fi

"$BASE/.venv/bin/pip" install --upgrade pip setuptools wheel >/dev/null 2>&1
echo "[INFO] Installazione librerie AI precompilate (puo richiedere 3-5 minuti al primo avvio)..."
"$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy yt-dlp "audio-separator[cpu]>=0.30.0"

cat > "$BASE/start-server.sh" <<EOF
#!/usr/bin/env bash
export HOST="127.0.0.1"
export PORT="8000"
export MODEL_DIR="$BASE/models"
export JOBS_DIR="$BASE/jobs"
export IDLE_SHUTDOWN_SEC="600"
export PRELOAD_MODELS="1"
export PRELOAD_FAST_ONLY="1"
export STAGE1_MODEL="UVR-MDX-NET-Voc_FT.onnx"
export STAGE2_MODEL="BS-Roformer-SW.ckpt"
export FAST_STAGE2_MODEL="htdemucs_6s.yaml"
cd "$BASE"
nohup "$BASE/.venv/bin/python" "$BASE/app.py" >> "$BASE/server.log" 2>&1 &
EOF
chmod +x "$BASE/start-server.sh"

# Crea micro-app macOS per registrare il protocollo stemforge:// (ignora parametri URI per sicurezza)
rm -rf "$APP_BUNDLE"
mkdir -p "$APP_BUNDLE/Contents/MacOS"

cat > "$APP_BUNDLE/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>launcher</string>
  <key>CFBundleIdentifier</key>
  <string>local.stemforge.launcher</string>
  <key>CFBundleName</key>
  <string>StemForgeLauncher</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>LSBackgroundOnly</key>
  <true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key>
      <string>StemForge Local AI Server</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>stemforge</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
EOF

cat > "$APP_BUNDLE/Contents/MacOS/launcher" <<EOF
#!/usr/bin/env bash
"$BASE/start-server.sh"
EOF
chmod +x "$APP_BUNDLE/Contents/MacOS/launcher"

LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREG" ]; then
  "$LSREG" -f "$APP_BUNDLE" >/dev/null 2>&1 || true
fi

echo ""
echo "[OK] Installazione completata! Avvio del server locale..."
"$BASE/start-server.sh"
echo "Torna su StemForge nel browser: http://localhost:8000 verra rilevato automaticamente."
