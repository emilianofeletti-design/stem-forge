@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
set "BASE=%LOCALAPPDATA%\StemForgeServer"

echo ============================================================
echo   StemForge — Disinstallazione Completa Server & Modelli AI
echo ============================================================
echo.

echo [1/3] Arresto del server locale se attivo...
curl -s -X POST http://127.0.0.1:8000/api/shutdown >nul 2>&1
timeout /t 2 /nobreak >nul
if exist "%BASE%\server.pid" (
    set /p SF_PID=<"%BASE%\server.pid"
    if defined SF_PID taskkill /F /PID !SF_PID! >nul 2>&1
    timeout /t 1 /nobreak >nul
)

echo [2/3] Rimozione protocollo stemforge:// ...
reg delete "HKCU\Software\Classes\stemforge" /f >nul 2>&1

echo [3/3] Eliminazione server, ambiente Python e tutti i modelli AI...
if exist "%BASE%" (
    rmdir /s /q "%BASE%"
    if exist "%BASE%" (
        timeout /t 2 /nobreak >nul
        rmdir /s /q "%BASE%"
    )
)

echo.
if exist "%BASE%" (
    echo [AVVISO] Alcuni file erano ancora in uso. Elimina manualmente la cartella: %BASE%
) else (
    echo [OK] StemForge Server Locale, modelli AI e protocollo stemforge:// rimossi completamente.
)
pause
