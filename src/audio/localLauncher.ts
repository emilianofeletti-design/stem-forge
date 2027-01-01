import backendAppPyRaw from '../../backend/app.py?raw';
import { triggerBlobDownload } from './wavExporter';

export type LocalInstallerOs = 'windows' | 'mac' | 'linux';

export function detectUserOs(): LocalInstallerOs {
  if (typeof navigator === 'undefined') return 'windows';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'mac';
  if (ua.includes('linux') && !ua.includes('android')) return 'linux';
  return 'windows';
}

function utf8ToBase64Lines(text: string, lineWidth = 76): string[] {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const b64 = btoa(binary);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += lineWidth) {
    lines.push(b64.slice(i, i + lineWidth));
  }
  return lines;
}

function buildWindowsSelfContainedBat(): string {
  const b64Lines = utf8ToBase64Lines(backendAppPyRaw);
  const b64Payload = b64Lines.join('\r\n');

  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableDelayedExpansion',
    '',
    'echo ============================================================',
    'echo   StemForge — Installazione Motore AI Locale (1-Clic)',
    'echo ============================================================',
    'echo.',
    'echo Questo setup configura il motore AI sul tuo PC una sola volta:',
    'echo   - Nessun avvio automatico all\'accensione del PC',
    'echo   - Si accende solo quando clicchi "Avvia PC Locale" sul sito',
    'echo   - Si spegne da solo 20 minuti dopo aver chiuso StemForge',
    'echo.',
    '',
    'set "BASE=%LOCALAPPDATA%\\StemForgeServer"',
    '',
    'rem --- 1. Individua Python compatibile 3.10 - 3.12 (evita bug diffq-fixed su Python 3.13/3.14+) ---',
    'set "PY_EXE="',
    'set "PY_ARGS="',
    'for %%V in (-3.11 -3.12 -3.10) do (',
    '    py %%V -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1',
    '    if !errorlevel! == 0 (',
    '        set "PY_EXE=py"',
    '        set "PY_ARGS=%%V"',
    '        goto :python_found',
    '    )',
    ')',
    'for %%E in ("%LOCALAPPDATA%\\Programs\\Python\\Python311\\python.exe" "%LOCALAPPDATA%\\Programs\\Python\\Python312\\python.exe" "%LOCALAPPDATA%\\Programs\\Python\\Python310\\python.exe" "%ProgramFiles%\\Python311\\python.exe" "%ProgramFiles%\\Python312\\python.exe" "C:\\Python311\\python.exe" "C:\\Python312\\python.exe") do (',
    '    if exist "%%~E" (',
    '        "%%~E" -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1',
    '        if !errorlevel! == 0 (',
    '            set "PY_EXE=%%~E"',
    '            set "PY_ARGS="',
    '            goto :python_found',
    '        )',
    '    )',
    ')',
    'python -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1',
    'if %errorlevel% == 0 (',
    '    set "PY_EXE=python"',
    '    set "PY_ARGS="',
    '    goto :python_found',
    ')',
    '',
    'echo [INFO] Serve Python 3.11 o 3.12 ^(Python 3.13/3.14+ non ha ancora tutti i pacchetti AI precompilati^).',
    'echo [INFO] Installazione automatica di Python 3.11 affiancato ^(non rimuove la tua versione attuale^)...',
    'where winget >nul 2>&1',
    'if %errorlevel% == 0 (',
    '    winget install -e --id Python.Python.3.11 --scope user --accept-package-agreements --accept-source-agreements',
    '    for %%E in ("%LOCALAPPDATA%\\Programs\\Python\\Python311\\python.exe" "%ProgramFiles%\\Python311\\python.exe") do (',
    '        if exist "%%~E" (',
    '            set "PY_EXE=%%~E"',
    '            set "PY_ARGS="',
    '            goto :python_found',
    '        )',
    '    )',
    '    py -3.11 --version >nul 2>&1',
    '    if !errorlevel! == 0 (',
    '        set "PY_EXE=py"',
    '        set "PY_ARGS=-3.11"',
    '        goto :python_found',
    '    )',
    '    echo.',
    '    echo Python 3.11 installato! Chiudi questa finestra e riapri questo file con doppio clic.',
    '    pause',
    '    exit /b 0',
    ')',
    '',
    'echo [ERRORE] Scarica Python 3.11 da: https://www.python.org/downloads/release/python-3119/',
    'echo Durante l\'installazione spunta "Add python.exe to PATH", poi rilancia questo file.',
    'pause',
    'exit /b 1',
    '',
    ':python_found',
    'echo [OK] Trovato Python compatibile: %PY_EXE% %PY_ARGS%',
    '',
    'rem --- 1b. Ferma eventuale server StemForge precedente prima di aggiornare ---',
    'curl -s -m 2 -X POST http://127.0.0.1:8000/api/shutdown >nul 2>&1',
    'if exist "%BASE%\\server.pid" (',
    '    set "OLD_PID="',
    '    set /p OLD_PID=<"%BASE%\\server.pid"',
    '    if defined OLD_PID taskkill /F /PID !OLD_PID! >nul 2>&1',
    '    del /q "%BASE%\\server.pid" >nul 2>&1',
    ')',
    'timeout /t 1 /nobreak >nul',
    '',
    'rem --- 2. Verifica opzionale FFmpeg ---',
    'where ffmpeg >nul 2>&1',
    'if not %errorlevel% == 0 (',
    '    where winget >nul 2>&1',
    '    if !errorlevel! == 0 (',
    '        echo [INFO] Installazione FFmpeg per supporto audio completo...',
    '        winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements >nul 2>&1',
    '    )',
    ')',
    '',
    'rem --- 3. Crea cartella utente ed estrae app.py incorporato via Python (nessun limite cmd.exe o certutil) ---',
    'if not exist "%BASE%" mkdir "%BASE%"',
    'if not exist "%BASE%\\models" mkdir "%BASE%\\models"',
    'if not exist "%BASE%\\jobs" mkdir "%BASE%\\jobs"',
    '',
    'echo [INFO] Estrazione server StemForge in %BASE%...',
    '"%PY_EXE%" %PY_ARGS% -c "import base64, pathlib, sys; txt=pathlib.Path(sys.argv[1]).read_text(encoding=\'utf-8\', errors=\'ignore\'); m1=\'::STEMFORGE_B64_\'+\'START\'; m2=\'::STEMFORGE_B64_\'+\'END\'; body=txt.split(m1)[1].split(m2)[0]; pathlib.Path(sys.argv[2]).write_bytes(base64.b64decode(\'\'.join(body.split())))" "%~f0" "%BASE%\\app.py"',
    'if not %errorlevel% == 0 (',
    '    echo [ERRORE] Estrazione di app.py fallita.',
    '    pause',
    '    exit /b 1',
    ')',
    '"%PY_EXE%" %PY_ARGS% -m py_compile "%BASE%\\app.py"',
    'if not %errorlevel% == 0 (',
    '    echo [ERRORE] Verifica sintassi di app.py fallita.',
    '    pause',
    '    exit /b 1',
    ')',
    '',
    'rem --- 4. Verifica o ricrea ambiente virtuale isolato con Python 3.10-3.12 ---',
    'if exist "%BASE%\\.venv\\Scripts\\python.exe" (',
    '    "%BASE%\\.venv\\Scripts\\python.exe" -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1',
    '    if !errorlevel! neq 0 (',
    '        echo [INFO] Rimozione precedente ambiente virtuale incompatibile ^(Python 3.13/3.14+^)...',
    '        rmdir /s /q "%BASE%\\.venv"',
    '    )',
    ')',
    'if not exist "%BASE%\\.venv\\Scripts\\python.exe" (',
    '    echo [INFO] Creazione ambiente Python 3.11 isolato...',
    '    "%PY_EXE%" %PY_ARGS% -m venv "%BASE%\\.venv"',
    '    if !errorlevel! neq 0 (',
    '        echo [ERRORE] Impossibile creare il virtualenv Python.',
    '        pause',
    '        exit /b 1',
    '    )',
    ')',
    '',
    'set "VENV_PY=%BASE%\\.venv\\Scripts\\python.exe"',
    'set "VENV_PIP=%BASE%\\.venv\\Scripts\\pip.exe"',
    '',
    'echo [INFO] Aggiornamento pip, setuptools e wheel...',
    '"%VENV_PY%" -m pip install --upgrade pip setuptools wheel >nul 2>&1',
    '',
    'rem --- 5. Rilevamento GPU NVIDIA ---',
    'set "HAS_GPU=0"',
    'nvidia-smi >nul 2>&1',
    'if %errorlevel% == 0 set "HAS_GPU=1"',
    '',
    'echo [INFO] Verifica/installazione librerie AI precompilate ^(veloce se gia installate^)...',
    'set "PIP_ERR=0"',
    'if "%HAS_GPU%"=="1" (',
    '    echo [OK] Rilevata GPU NVIDIA: configurazione supporto CUDA...',
    '    "%VENV_PIP%" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[gpu]>=0.30.0"',
    '    set "PIP_ERR=!errorlevel!"',
    '    set "DEFAULT_S1=model_bs_roformer_ep_317_sdr_12.9755.ckpt"',
    ') else (',
    '    echo [INFO] Nessuna GPU NVIDIA rilevata: configurazione CPU multi-core + GPU Windows DirectML...',
    '    "%VENV_PIP%" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[cpu]>=0.30.0"',
    '    set "PIP_ERR=!errorlevel!"',
    '    set "DEFAULT_S1=UVR-MDX-NET-Voc_FT.onnx"',
    '    if "!PIP_ERR!"=="0" (',
    '        echo [INFO] Abilitazione accelerazione GPU Windows ^(DirectML per modelli ONNX^)...',
    '        "%VENV_PIP%" uninstall -y onnxruntime >nul 2>&1',
    '        "%VENV_PIP%" install --prefer-binary onnxruntime-directml >nul 2>&1',
    '        "%VENV_PY%" -c "import onnxruntime as ort; assert \'DmlExecutionProvider\' in ort.get_available_providers()" >nul 2>&1',
    '        if !errorlevel! == 0 (',
    '            echo [OK] Accelerazione GPU Windows DirectML attiva per modelli ONNX!',
    '        ) else (',
    '            echo [INFO] DirectML non disponibile su questo PC: ripristino ONNX CPU standard...',
    '            "%VENV_PIP%" uninstall -y onnxruntime-directml >nul 2>&1',
    '            "%VENV_PIP%" install --prefer-binary onnxruntime >nul 2>&1',
    '        )',
    '    )',
    ')',
    '',
    'if not "!PIP_ERR!"=="0" (',
    '    echo [ERRORE] Errore durante l\'installazione dei pacchetti Python.',
    '    pause',
    '    exit /b 1',
    ')',
    '',
    'echo [INFO] Installazione motore Transformer trascrizione spartiti YourMT3+ / MR-MT3 ^(PyPI^)...',
    '"%VENV_PIP%" install --prefer-binary mido mt3-infer',
    'if not !errorlevel! == 0 (',
    '    echo [AVVISO] YourMT3+ non installato automaticamente; provo Dettato AI...',
    ') else (',
    '    echo [OK] YourMT3+ / MR-MT3 installato per trascrizione spartiti multi-strumento!',
    ')',
    '',
    'echo [INFO] Installazione motore AI trascrizione Dettato ^(GitHub ZIP, senza git^)...',
    '"%VENV_PIP%" install --prefer-binary "https://github.com/kobimusic/dettato/archive/refs/heads/main.zip"',
    'if not !errorlevel! == 0 (',
    '    echo [AVVISO] Dettato AI non installato automaticamente; restano attivi YourMT3+ e Basic Pitch.',
    ') else (',
    '    echo [OK] Dettato AI installato per trascrizione spartiti e tablatura pro!',
    ')',
    '',
    'echo [INFO] Installazione motore testo karaoke Faster-Whisper ^(MIT^)...',
    '"%VENV_PIP%" install --prefer-binary faster-whisper',
    'if not !errorlevel! == 0 (',
    '    echo [AVVISO] Faster-Whisper non installato automaticamente; resta disponibile Whisper nel browser.',
    ') else (',
    '    echo [OK] Faster-Whisper installato per testo sincronizzato locale ad alta precisione!',
    ')',
    '',
    'rem --- 6. Scrive launcher on-demand (auto-spegnimento dopo 20 min di inattivita) ---',
    '(',
    '    echo @echo off',
    '    echo setlocal',
    '    echo set "BASE=%BASE%"',
    '    echo set "HOST=127.0.0.1"',
    '    echo set "PORT=8000"',
    '    echo set "MODEL_DIR=%%BASE%%\\models"',
    '    echo set "JOBS_DIR=%%BASE%%\\jobs"',
    '    echo set "IDLE_SHUTDOWN_SEC=1200"',
    '    echo set "PRELOAD_MODELS=1"',
    '    echo set "PRELOAD_FAST_ONLY=1"',
    '    echo set "STAGE1_MODEL=%DEFAULT_S1%"',
    '    echo set "STAGE2_MODEL=BS-Roformer-SW.ckpt"',
    '    echo set "FAST_STAGE2_MODEL=htdemucs_6s.yaml"',
    '    echo cd /d "%%BASE%%"',
    '    echo "%%BASE%%\\.venv\\Scripts\\python.exe" "%%BASE%%\\app.py" ^>^> "%%BASE%%\\server.log" 2^>^&1',
    ') > "%BASE%\\run-server.bat"',
    '',
    '(',
    '    echo Set WshShell = CreateObject^("WScript.Shell"^)',
    '    echo WshShell.Run Chr^(34^) ^& "%BASE%\\run-server.bat" ^& Chr^(34^), 0, False',
    ') > "%BASE%\\launch-hidden.vbs"',
    '',
    'rem --- 7. Registra protocollo utente stemforge:// (NO admin, NO avvio automatico, NO parametri shell) ---',
    'reg add "HKCU\\Software\\Classes\\stemforge" /ve /d "URL:StemForge Local AI Server" /f >nul',
    'reg add "HKCU\\Software\\Classes\\stemforge" /v "URL Protocol" /d "" /f >nul',
    'reg add "HKCU\\Software\\Classes\\stemforge\\shell\\open\\command" /ve /d "wscript.exe \\"%BASE%\\launch-hidden.vbs\\"" /f >nul',
    '',
    'rem --- 8. Crea script di disinstallazione completa nella cartella utente ---',
    '(',
    '    echo @echo off',
    '    echo chcp 65001 ^>nul',
    '    echo echo Arresto server locale e rimozione completa di StemForge ^(server, modelli AI, protocollo^)...',
    '    echo curl -s -X POST http://127.0.0.1:8000/api/shutdown ^>nul 2^>^&1',
    '    echo timeout /t 2 /nobreak ^>nul',
    '    echo reg delete "HKCU\\Software\\Classes\\stemforge" /f ^>nul 2^>^&1',
    '    echo start /b "" cmd /c "timeout /t 2 /nobreak >nul ^& rmdir /s /q ""%BASE%"""',
    '    echo echo [OK] Protocollo rimosso e cartella %BASE% ^(inclusi modelli AI^) in eliminazione.',
    '    echo pause',
    ') > "%BASE%\\disinstalla-stemforge.bat"',
    '',
    'echo.',
    'echo [INFO] Verifica dipendenze installate...',
    '"%VENV_PY%" -c "import fastapi, uvicorn, soundfile, numpy; from audio_separator.separator import Separator" >nul 2>&1',
    'if not %errorlevel% == 0 (',
    '    echo [AVVISO] Alcune librerie non risultano importabili. Riprova a eseguire questo file.',
    '    pause',
    '    exit /b 1',
    ')',
    '',
    'echo ============================================================',
    'echo [OK] Installazione completata!',
    'echo ============================================================',
    'echo.',
    'echo Il motore AI NON e stato avviato automaticamente.',
    'echo Torna su StemForge nel browser e clicca "Avvia PC Locale"',
    'echo quando vuoi usarlo ^(e "Spegni" per chiuderlo subito^).',
    'echo.',
    'pause',
    'exit /b 0',
    '',
    '::STEMFORGE_B64_START',
    b64Payload,
    '::STEMFORGE_B64_END',
  ];

  return lines.join('\r\n') + '\r\n';
}

function buildMacSelfContainedCommand(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  StemForge — Installazione Server AI Locale (macOS)"
echo "============================================================"
echo ""
echo "  - Nessun avvio automatico all'accensione del Mac"
echo "  - Si accende solo cliccando 'Avvia Server Locale' sul sito"
echo "  - Si spegne da solo 10 minuti dopo aver chiuso StemForge"
echo ""

BASE="$HOME/Library/Application Support/StemForgeServer"
APP_BUNDLE="$HOME/Applications/StemForgeLauncher.app"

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
  echo "[ERRORE] Serve Python 3.11 o 3.12 (Python 3.13/3.14+ non ha ancora tutti i wheel AI)."
  echo "Installalo con: brew install python@3.11  oppure da https://www.python.org/downloads/release/python-3119/"
  exit 1
fi

echo "[OK] Python compatibile trovato: $PY_BIN"

mkdir -p "$BASE/models" "$BASE/jobs" "$HOME/Applications"

cat <<'STEMFORGE_APP_PY_EOF' > "$BASE/app.py"
${backendAppPyRaw.trimEnd()}
STEMFORGE_APP_PY_EOF

if [ -x "$BASE/.venv/bin/python" ]; then
  if ! "$BASE/.venv/bin/python" -c "import sys; raise SystemExit(0 if (3,10)<=sys.version_info[:2]<=(3,12) else 1)" >/dev/null 2>&1; then
    echo "[INFO] Ricreazione ambiente virtuale con Python compatibile..."
    rm -rf "$BASE/.venv"
  fi
fi

if [ ! -x "$BASE/.venv/bin/python" ]; then
  echo "[INFO] Creazione ambiente virtuale Python..."
  "$PY_BIN" -m venv "$BASE/.venv"
fi

"$BASE/.venv/bin/pip" install --upgrade pip setuptools wheel >/dev/null 2>&1
echo "[INFO] Installazione librerie AI precompilate (puo richiedere 3-5 minuti al primo avvio)..."
"$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[cpu]>=0.30.0"
echo "[INFO] Installazione YourMT3+ / MR-MT3 (trascrizione spartiti Transformer)..."
"$BASE/.venv/bin/pip" install --prefer-binary mido mt3-infer || echo "[AVVISO] YourMT3+ non installato; provo Dettato AI."
echo "[INFO] Installazione Dettato AI (GitHub ZIP)..."
"$BASE/.venv/bin/pip" install --prefer-binary "https://github.com/kobimusic/dettato/archive/refs/heads/main.zip" || echo "[AVVISO] Dettato AI non installato; restano attivi YourMT3+ e separazione stem."
echo "[INFO] Installazione Faster-Whisper (testo karaoke locale)..."
"$BASE/.venv/bin/pip" install --prefer-binary faster-whisper || echo "[AVVISO] Faster-Whisper non installato; resta attivo Whisper nel browser."

cat > "$BASE/start-server.sh" <<EOF
#!/usr/bin/env bash
export HOST="127.0.0.1"
export PORT="8000"
export MODEL_DIR="$BASE/models"
export JOBS_DIR="$BASE/jobs"
export IDLE_SHUTDOWN_SEC="1200"
export PRELOAD_MODELS="1"
export PRELOAD_FAST_ONLY="1"
export STAGE1_MODEL="UVR-MDX-NET-Voc_FT.onnx"
export STAGE2_MODEL="BS-Roformer-SW.ckpt"
export FAST_STAGE2_MODEL="htdemucs_6s.yaml"
cd "$BASE"
nohup "$BASE/.venv/bin/python" "$BASE/app.py" >> "$BASE/server.log" 2>&1 &
EOF
chmod +x "$BASE/start-server.sh"

cat > "$BASE/disinstalla-stemforge.command" <<EOF
#!/usr/bin/env bash
curl -s -X POST http://127.0.0.1:8000/api/shutdown >/dev/null 2>&1 || true
rm -rf "$APP_BUNDLE" "$BASE"
echo "[OK] StemForge Server Locale disinstallato."
EOF
chmod +x "$BASE/disinstalla-stemforge.command"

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
echo "[OK] Installazione completata!"
echo "Il motore AI NON e stato avviato automaticamente."
echo "Torna su StemForge nel browser e clicca 'Avvia PC Locale' quando vuoi usarlo."
`;
}

function buildLinuxSelfContainedSh(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  StemForge — Installazione Server AI Locale (Linux)"
echo "============================================================"
echo ""
echo "  - Nessun avvio automatico al boot"
echo "  - Si accende solo cliccando 'Avvia Server Locale' sul sito"
echo "  - Si spegne da solo 10 minuti dopo aver chiuso StemForge"
echo ""

BASE="$HOME/.local/share/stemforge-server"
DESKTOP_FILE="$HOME/.local/share/applications/stemforge-handler.desktop"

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

cat <<'STEMFORGE_APP_PY_EOF' > "$BASE/app.py"
${backendAppPyRaw.trimEnd()}
STEMFORGE_APP_PY_EOF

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
  "$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[gpu]>=0.30.0"
  DEFAULT_S1="model_bs_roformer_ep_317_sdr_12.9755.ckpt"
else
  echo "[INFO] Modalita CPU multi-core..."
  "$BASE/.venv/bin/pip" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[cpu]>=0.30.0"
  DEFAULT_S1="UVR-MDX-NET-Voc_FT.onnx"
fi
echo "[INFO] Installazione YourMT3+ / MR-MT3 (trascrizione spartiti Transformer)..."
"$BASE/.venv/bin/pip" install --prefer-binary mido mt3-infer || echo "[AVVISO] YourMT3+ non installato; provo Dettato AI."
echo "[INFO] Installazione Dettato AI (GitHub ZIP)..."
"$BASE/.venv/bin/pip" install --prefer-binary "https://github.com/kobimusic/dettato/archive/refs/heads/main.zip" || echo "[AVVISO] Dettato AI non installato; restano attivi YourMT3+ e separazione stem."
echo "[INFO] Installazione Faster-Whisper (testo karaoke locale)..."
"$BASE/.venv/bin/pip" install --prefer-binary faster-whisper || echo "[AVVISO] Faster-Whisper non installato; resta attivo Whisper nel browser."

cat > "$BASE/start-server.sh" <<EOF
#!/usr/bin/env bash
export HOST="127.0.0.1"
export PORT="8000"
export MODEL_DIR="$BASE/models"
export JOBS_DIR="$BASE/jobs"
export IDLE_SHUTDOWN_SEC="1200"
export PRELOAD_MODELS="1"
export PRELOAD_FAST_ONLY="1"
export STAGE1_MODEL="$DEFAULT_S1"
export STAGE2_MODEL="BS-Roformer-SW.ckpt"
export FAST_STAGE2_MODEL="htdemucs_6s.yaml"
cd "$BASE"
nohup "$BASE/.venv/bin/python" "$BASE/app.py" >> "$BASE/server.log" 2>&1 &
EOF
chmod +x "$BASE/start-server.sh"

cat > "$BASE/disinstalla-stemforge.sh" <<EOF
#!/usr/bin/env bash
curl -s -X POST http://127.0.0.1:8000/api/shutdown >/dev/null 2>&1 || true
rm -f "$DESKTOP_FILE"
rm -rf "$BASE"
echo "[OK] StemForge Server Locale disinstallato."
EOF
chmod +x "$BASE/disinstalla-stemforge.sh"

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
echo "[OK] Installazione completata!"
echo "Il motore AI NON e stato avviato automaticamente."
echo "Torna su StemForge nel browser e clicca 'Avvia PC Locale' quando vuoi usarlo."
`;
}

function buildWindowsUninstallerBat(): string {
  const lines = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal EnableDelayedExpansion',
    'set "BASE=%LOCALAPPDATA%\\StemForgeServer"',
    '',
    'echo ============================================================',
    'echo   StemForge — Disinstallazione Completa Server & Modelli AI',
    'echo ============================================================',
    'echo.',
    'echo Verranno rimossi:',
    'echo   - Server locale attivo su porta 8000',
    'echo   - Protocollo di avvio stemforge://',
    'echo   - Ambiente Python isolato ^(.venv^)',
    'echo   - Tutti i modelli AI scaricati, file temporanei e log',
    'echo   Cartella: %BASE%',
    'echo.',
    '',
    'echo [1/3] Arresto del server locale se attivo...',
    'curl -s -X POST http://127.0.0.1:8000/api/shutdown >nul 2>&1',
    'timeout /t 2 /nobreak >nul',
    '',
    'if exist "%BASE%\\server.pid" (',
    '    set /p SF_PID=<"%BASE%\\server.pid"',
    '    if defined SF_PID taskkill /F /PID !SF_PID! >nul 2>&1',
    '    timeout /t 1 /nobreak >nul',
    ')',
    '',
    'echo [2/3] Rimozione protocollo stemforge:// dal profilo utente...',
    'reg delete "HKCU\\Software\\Classes\\stemforge" /f >nul 2>&1',
    '',
    'echo [3/3] Eliminazione cartella server, ambiente Python e modelli AI...',
    'if exist "%BASE%" (',
    '    rmdir /s /q "%BASE%"',
    '    if exist "%BASE%" (',
    '        timeout /t 2 /nobreak >nul',
    '        rmdir /s /q "%BASE%"',
    '    )',
    ')',
    '',
    'echo.',
    'if exist "%BASE%" (',
    '    echo [AVVISO] Alcuni file erano ancora bloccati. Chiudi eventuali finestre aperte ed elimina manualmente: %BASE%',
    ') else (',
    '    echo [OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente.',
    ')',
    'echo.',
    'pause',
  ];
  return lines.join('\r\n') + '\r\n';
}

function buildMacUninstallerCommand(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME/Library/Application Support/StemForgeServer"
APP_BUNDLE="$HOME/Applications/StemForgeLauncher.app"

echo "============================================================"
echo "  StemForge — Disinstallazione Completa Server & Modelli AI"
echo "============================================================"
echo ""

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

echo ""
echo "[OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente."
`;
}

function buildLinuxUninstallerSh(): string {
  return `#!/usr/bin/env bash
set -euo pipefail

BASE="$HOME/.local/share/stemforge-server"
DESKTOP_FILE="$HOME/.local/share/applications/stemforge-handler.desktop"

echo "============================================================"
echo "  StemForge — Disinstallazione Completa Server & Modelli AI"
echo "============================================================"
echo ""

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

echo ""
echo "[OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente."
`;
}

export function downloadStandaloneLocalInstaller(os: LocalInstallerOs): void {
  if (os === 'windows') {
    const content = buildWindowsSelfContainedBat();
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, 'Installa-StemForge-Windows.bat');
    return;
  }
  if (os === 'mac') {
    const content = buildMacSelfContainedCommand();
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, 'Installa-StemForge-Mac.command');
    return;
  }
  const content = buildLinuxSelfContainedSh();
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, 'installa-stemforge-linux.sh');
}

export function downloadStandaloneLocalUninstaller(os: LocalInstallerOs): void {
  if (os === 'windows') {
    const content = buildWindowsUninstallerBat();
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, 'Disinstalla-StemForge-Windows.bat');
    return;
  }
  if (os === 'mac') {
    const content = buildMacUninstallerCommand();
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, 'Disinstalla-StemForge-Mac.command');
    return;
  }
  const content = buildLinuxUninstallerSh();
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  triggerBlobDownload(blob, 'disinstalla-stemforge-linux.sh');
}

/**
 * Triggers the OS-registered `stemforge://start` custom protocol without opening a popup window.
 */
export function triggerStemForgeProtocolStart(): void {
  const link = document.createElement('a');
  link.href = 'stemforge://start';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
