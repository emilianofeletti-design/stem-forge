@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

echo ============================================================
echo   StemForge — Installazione Server AI Locale (On-Demand)
echo ============================================================
echo.
echo Questo setup configura il server sul tuo PC una sola volta:
echo   - Nessun avvio automatico all'accensione del PC
echo   - Si avvia solo quando clicchi "Avvia Server Locale" sul sito
echo   - Si spegne da solo 10 minuti dopo aver chiuso StemForge
echo.

set "BASE=%LOCALAPPDATA%\StemForgeServer"
set "SRC_BACKEND=%~dp0.."

if not exist "%SRC_BACKEND%\app.py" (
    echo [ERRORE] File backend\app.py non trovato accanto a questo script.
    echo Scarica l'installer autonomo direttamente dalla pagina web di StemForge.
    pause
    exit /b 1
)

rem --- 1. Individua Python compatibile 3.10 - 3.12 (evita bug diffq-fixed su Python 3.13/3.14+) ---
set "PY_EXE="
set "PY_ARGS="
for %%V in (-3.11 -3.12 -3.10) do (
    py %%V -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1
    if !errorlevel! == 0 (
        set "PY_EXE=py"
        set "PY_ARGS=%%V"
        goto :python_found
    )
)
for %%E in ("%LOCALAPPDATA%\Programs\Python\Python311\python.exe" "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" "%LOCALAPPDATA%\Programs\Python\Python310\python.exe" "%ProgramFiles%\Python311\python.exe" "%ProgramFiles%\Python312\python.exe" "C:\Python311\python.exe" "C:\Python312\python.exe") do (
    if exist "%%~E" (
        "%%~E" -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1
        if !errorlevel! == 0 (
            set "PY_EXE=%%~E"
            set "PY_ARGS="
            goto :python_found
        )
    )
)
python -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1
if %errorlevel% == 0 (
    set "PY_EXE=python"
    set "PY_ARGS="
    goto :python_found
)

echo [INFO] Serve Python 3.11 o 3.12 ^(Python 3.13/3.14+ non ha ancora tutti i pacchetti AI precompilati^).
echo [INFO] Installazione automatica di Python 3.11 affiancato...
where winget >nul 2>&1
if %errorlevel% == 0 (
    winget install -e --id Python.Python.3.11 --scope user --accept-package-agreements --accept-source-agreements
    for %%E in ("%LOCALAPPDATA%\Programs\Python\Python311\python.exe" "%ProgramFiles%\Python311\python.exe") do (
        if exist "%%~E" (
            set "PY_EXE=%%~E"
            set "PY_ARGS="
            goto :python_found
        )
    )
    py -3.11 --version >nul 2>&1
    if !errorlevel! == 0 (
        set "PY_EXE=py"
        set "PY_ARGS=-3.11"
        goto :python_found
    )
    echo.
    echo Python 3.11 installato! Chiudi questa finestra e riapri setup-windows.bat.
    pause
    exit /b 0
)

echo [ERRORE] Scarica Python 3.11 da https://www.python.org/downloads/release/python-3119/
echo Durante l'installazione spunta "Add python.exe to PATH", poi rilancia questo file.
pause
exit /b 1

:python_found
echo [OK] Trovato Python compatibile: %PY_EXE% %PY_ARGS%

rem --- 2. Verifica opzionale FFmpeg ---
where ffmpeg >nul 2>&1
if not %errorlevel% == 0 (
    where winget >nul 2>&1
    if !errorlevel! == 0 (
        echo [INFO] Installazione FFmpeg per supporto audio completo...
        winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements >nul 2>&1
    )
)

rem --- 3. Crea cartella utente e copia app.py ---
if not exist "%BASE%" mkdir "%BASE%"
if not exist "%BASE%\models" mkdir "%BASE%\models"
if not exist "%BASE%\jobs" mkdir "%BASE%\jobs"
copy /Y "%SRC_BACKEND%\app.py" "%BASE%\app.py" >nul

rem --- 4. Verifica o ricrea ambiente virtuale isolato con Python 3.10-3.12 ---
if exist "%BASE%\.venv\Scripts\python.exe" (
    "%BASE%\.venv\Scripts\python.exe" -c "import sys; assert sys.version_info.major==3 and sys.version_info.minor in [10,11,12]" >nul 2>&1
    if !errorlevel! neq 0 (
        echo [INFO] Rimozione precedente ambiente virtuale incompatibile...
        rmdir /s /q "%BASE%\.venv"
    )
)
if not exist "%BASE%\.venv\Scripts\python.exe" (
    echo [INFO] Creazione ambiente Python 3.11 isolato...
    "%PY_EXE%" %PY_ARGS% -m venv "%BASE%\.venv"
    if !errorlevel! neq 0 (
        echo [ERRORE] Impossibile creare il virtualenv Python.
        pause
        exit /b 1
    )
)

set "VENV_PY=%BASE%\.venv\Scripts\python.exe"
set "VENV_PIP=%BASE%\.venv\Scripts\pip.exe"

echo [INFO] Aggiornamento pip, setuptools e wheel...
"%VENV_PY%" -m pip install --upgrade pip setuptools wheel >nul 2>&1

rem --- 5. Rilevamento GPU NVIDIA ---
set "HAS_GPU=0"
nvidia-smi >nul 2>&1
if %errorlevel% == 0 set "HAS_GPU=1"

echo [INFO] Installazione librerie AI precompilate ^(solo al primo avvio, puo richiedere 3-5 minuti^)...
set "PIP_ERR=0"
if "%HAS_GPU%"=="1" (
    echo [OK] Rilevata GPU NVIDIA: installazione supporto CUDA...
    "%VENV_PIP%" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[gpu]>=0.30.0"
    set "PIP_ERR=!errorlevel!"
    set "DEFAULT_S1=model_bs_roformer_ep_317_sdr_12.9755.ckpt"
) else (
    echo [INFO] Nessuna GPU NVIDIA rilevata: installazione modalita CPU multi-core...
    "%VENV_PIP%" install --prefer-binary fastapi "uvicorn[standard]" python-multipart soundfile numpy scipy yt-dlp "audio-separator[cpu]>=0.30.0"
    set "PIP_ERR=!errorlevel!"
    set "DEFAULT_S1=UVR-MDX-NET-Voc_FT.onnx"
)

if not "!PIP_ERR!"=="0" (
    echo [ERRORE] Errore durante l'installazione dei pacchetti Python.
    pause
    exit /b 1
)

echo [INFO] Installazione motore Transformer trascrizione spartiti YourMT3+ / MR-MT3 ^(PyPI^)...
"%VENV_PIP%" install --prefer-binary mido mt3-infer
if not !errorlevel! == 0 (
    echo [AVVISO] YourMT3+ non installato automaticamente; provo Dettato AI...
) else (
    echo [OK] YourMT3+ / MR-MT3 installato per trascrizione spartiti multi-strumento!
)

echo [INFO] Installazione motore AI trascrizione Dettato ^(GitHub ZIP, senza git^)...
"%VENV_PIP%" install --prefer-binary "https://github.com/kobimusic/dettato/archive/refs/heads/main.zip"
if not !errorlevel! == 0 (
    echo [AVVISO] Dettato AI non installato automaticamente; restano attivi YourMT3+ e Basic Pitch.
) else (
    echo [OK] Dettato AI installato per trascrizione spartiti e tablatura pro!
)

echo [INFO] Installazione motore testo karaoke Faster-Whisper ^(MIT^)...
"%VENV_PIP%" install --prefer-binary faster-whisper
if not !errorlevel! == 0 (
    echo [AVVISO] Faster-Whisper non installato automaticamente; resta disponibile Whisper nel browser.
) else (
    echo [OK] Faster-Whisper installato per testo sincronizzato locale ad alta precisione!
)

rem --- 6. Scrive launcher on-demand (con auto-spegnimento dopo 10 min di inattivita) ---
(
    echo @echo off
    echo setlocal
    echo set "BASE=%BASE%"
    echo set "HOST=127.0.0.1"
    echo set "PORT=8000"
    echo set "MODEL_DIR=%%BASE%%\models"
    echo set "JOBS_DIR=%%BASE%%\jobs"
    echo set "IDLE_SHUTDOWN_SEC=600"
    echo set "PRELOAD_MODELS=1"
    echo set "PRELOAD_FAST_ONLY=1"
    echo set "STAGE1_MODEL=%DEFAULT_S1%"
    echo set "STAGE2_MODEL=BS-Roformer-SW.ckpt"
    echo set "FAST_STAGE2_MODEL=htdemucs_6s.yaml"
    echo cd /d "%%BASE%%"
    echo "%%BASE%%\.venv\Scripts\python.exe" "%%BASE%%\app.py" ^>^> "%%BASE%%\server.log" 2^>^&1
) > "%BASE%\run-server.bat"

(
    echo Set WshShell = CreateObject^("WScript.Shell"^)
    echo WshShell.Run Chr^(34^) ^& "%BASE%\run-server.bat" ^& Chr^(34^), 0, False
) > "%BASE%\launch-hidden.vbs"

rem --- 7. Registra protocollo utente stemforge:// (NO admin, NO avvio automatico, NO parametri shell) ---
reg add "HKCU\Software\Classes\stemforge" /ve /d "URL:StemForge Local AI Server" /f >nul
reg add "HKCU\Software\Classes\stemforge" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\stemforge\shell\open\command" /ve /d "wscript.exe \"%BASE%\launch-hidden.vbs\"" /f >nul

rem --- 8. Crea script di disinstallazione completa nella stessa cartella ---
(
    echo @echo off
    echo chcp 65001 ^>nul
    echo curl -s -X POST http://127.0.0.1:8000/api/shutdown ^>nul 2^>^&1
    echo timeout /t 2 /nobreak ^>nul
    echo reg delete "HKCU\Software\Classes\stemforge" /f ^>nul 2^>^&1
    echo start /b "" cmd /c "timeout /t 2 /nobreak >nul ^& rmdir /s /q ""%BASE%"""
    echo echo [OK] Protocollo stemforge:// rimosso e cartella %BASE% ^(inclusi modelli AI^) in eliminazione.
    echo pause
) > "%BASE%\disinstalla-stemforge.bat"

echo.
echo [OK] Installazione completata!
echo Il motore AI NON e stato avviato automaticamente.
echo Torna su StemForge nel browser e clicca "Avvia PC Locale" quando vuoi usarlo.
echo.
pause
