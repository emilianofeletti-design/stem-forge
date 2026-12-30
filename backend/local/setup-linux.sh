#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  StemForge — Installazione Server AI Locale (Linux)"
echo "============================================================"
echo ""
echo "  - Nessun avvio automatico al boot"
echo "  - Si avvia solo cliccando 'Avvia Server Locale' sul sito"
echo "  - Si spegne da solo dopo 10 minuti di inattivita"
echo ""

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_BACKEND="$(cd "$SCRIPT_DIR/.." && pwd)"
BASE="$HOME/.local/share/stemforge-server"
DESKTOP_FILE="$HOME/.local/share/applications/stemforge-handler.desktop"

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
  echo "[ERRORE] Serve Python 3.11 o 3.12 (es. sudo apt install python3.11 python3.11-venv)."
  exit 1
fi

mkdir -p "$BASE/models" "$BASE/jobs" "$HOME/.local/share/applications"
cp "$SRC_BACKEND/app.py" "$BASE/app.py"

if [ -x "$BASE/.venv/bin/python" ]; then
  if ! "$BASE/.venv/bin/python" -c "import sys; raise SystemExit(0 if (3,10)<=sys.version_info[:2]<=(3,12) else 1)" >/dev/null 2>&1; then
    rm -rf "$BASE/.venv"
  fi
fi

if [ ! -x "$BASE/.venv/bin/python" ]; then
  "$PY_BIN" -m venv "$BASE/.venv"
fi

"$BASE/.venv/bin/pip" install --upgrade pip setuptools wheel >/dev/null 2>&1

if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
  echo "[OK] GPU NVIDIA rilevata: installazione CUDA..."
  "$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy yt-dlp "audio-separator[gpu]>=0.30.0"
  DEFAULT_S1="model_bs_roformer_ep_317_sdr_12.9755.ckpt"
else
  echo "[INFO] Modalita CPU multi-core..."
  "$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy yt-dlp "audio-separator[cpu]>=0.30.0"
  DEFAULT_S1="UVR-MDX-NET-Voc_FT.onnx"
fi

cat > "$BASE/start-server.sh" <<EOF
#!/usr/bin/env bash
export HOST="127.0.0.1"
export PORT="8000"
export MODEL_DIR="$BASE/models"
export JOBS_DIR="$BASE/jobs"
export IDLE_SHUTDOWN_SEC="600"
export PRELOAD_MODELS="1"
export PRELOAD_FAST_ONLY="1"
export STAGE1_MODEL="$DEFAULT_S1"
export STAGE2_MODEL="BS-Roformer-SW.ckpt"
export FAST_STAGE2_MODEL="htdemucs_6s.yaml"
cd "$BASE"
nohup "$BASE/.venv/bin/python" "$BASE/app.py" >> "$BASE/server.log" 2>&1 &
EOF
chmod +x "$BASE/start-server.sh"

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=StemForge Local AI Server
Exec=$BASE/start-server.sh
Terminal=false
NoDisplay=true
MimeType=x-scheme-handler/stemforge;
EOF

if command -v xdg-mime >/dev/null 2>&1; then
  xdg-mime default stemforge-handler.desktop x-scheme-handler/stemforge || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

echo ""
echo "[OK] Installazione completata! Avvio del server locale..."
"$BASE/start-server.sh"
echo "Torna su StemForge nel browser: http://localhost:8000 verra rilevato automaticamente."
