# Server AI Locale On-Demand & Cloud GPU per StemForge

Eseguire i modelli neurali (**BS-RoFormer ep_317**, **BS-RoFormer-SW 6-Stem**, **HTDemucs 6-Stem**, **UVR MDX-Net**) sul proprio PC o su un server con GPU NVIDIA mantiene i pesi **caldi in memoria (RAM/VRAM)** ed evita download ripetitivi o errori WebGPU nel browser.

Il frontend su **GitHub Pages** resta statico e invariato: si collega automaticamente a `http://localhost:8000` oppure a qualsiasi URL HTTPS cloud.

---

## Opzione 1 (Gratis per ogni utente): PC Locale On-Demand (`stemforge://`)

Pensata per utenti normali (zero PowerShell, zero Docker, **zero avvio automatico**):

1. **Setup una tantum**
   - Dall'interfaccia web di StemForge → **Server AI (GPU)** clicca **Installa Windows (.bat)**, **Installa Mac (.command)** o **Installa Linux (.sh)** (file singolo autonomo, oppure usa gli script in `backend/local/`).
   - Eseguilo con doppio clic **una sola volta**:
     - installa tutto nella cartella del profilo utente (senza permessi di amministratore);
     - rileva automaticamente eventuale **GPU NVIDIA (CUDA)**, **Apple Silicon (MPS)** o **PC con grafica condivisa/CPU** (impostando automaticamente la cascata veloce multi-core **UVR MDX-Net → HTDemucs**, 5–10× più rapida del browser e senza crash WebGPU);
     - registra il protocollo personalizzato **`stemforge://`** (senza mai passare parametri esterni alla shell);
     - **non** aggiunge servizi né programmi all'avvio del sistema operativo.
2. **Avvio solo quando apri il sito**
   - Quando apri StemForge, l'app controlla automaticamente `http://localhost:8000/health`.
   - Se il server locale è spento, premi **Avvia Server Locale** (`stemforge://start`): il server parte silenziosamente in background, carica i modelli dal disco in pochi secondi e l'interfaccia passa subito in stato pronto.
3. **Spegnimento automatico**
   - Finché la scheda di StemForge resta aperta invia un segnale silenzioso (`POST /heartbeat`) ogni 45 secondi.
   - Dopo **10 minuti di inattività** dalla chiusura della scheda (mai durante una separazione in corso), il server si **spegne da solo** liberando 100% di RAM e GPU. Puoi anche spegnerlo istantaneamente con il tasto **Spegni** nell'app.
4. **Disinstallazione completa 1-clic (server, protocollo e modelli AI)**
   - Dall'interfaccia web clicca **Server AI (GPU) → Disinstalla** e scarica `Disinstalla-StemForge-Windows.bat` / `.command` / `.sh` (oppure usa `disinstalla-stemforge.*` nella cartella installata o `backend/local/uninstall-*`): arresta il server, rimuove il protocollo `stemforge://`, elimina l'ambiente Python e cancella **tutti i modelli AI scaricati**.
   - Se avevi scaricato anche modelli nel browser (OPFS), nella stessa barra è disponibile **Svuota cache modelli** per liberare subito lo spazio.

---

## Opzione 2 (Cloud Serverless): Modal.com — GPU L4

- **Credito gratuito mensile** (~$30/mese su piano Starter), **scala a zero** quando non la usi.
- **Un brano di 4 minuti** viene separato in **~10–15 secondi** con qualità massima (Cascata **BS-RoFormer ep_317 → BS-RoFormer-SW 6-Stem**).
- I modelli restano salvati in un **Volume persistente** (`stemforge-models-cache`) e caldi in GPU per 5 minuti dopo ogni richiesta (`scaledown_window=300`).

```bash
pip install modal
modal setup
modal deploy backend/modal_app.py
```

Al termine copia l'URL HTTPS stampato da Modal (es. `https://tuo-utente--stemforge-ai-gpu-web-app.modal.run`) e incollalo nel pannello **Server AI (GPU)** di StemForge.

---

## Opzione 3: Docker su Server / PC / RunPod / Vast.ai

```bash
cd backend
docker compose up -d --build
```

- Se hai una GPU NVIDIA, decommenta la sezione `deploy.resources` in `docker-compose.yml` (richiede `nvidia-container-toolkit`).
- I modelli vengono salvati una sola volta nella cartella locale `./backend/models` e caricati in RAM/VRAM all'avvio del container.
- L'API risponde su `http://localhost:8000` (o sull'URL HTTPS pubblico del tuo server).

---

## Endpoint e Variabili d'ambiente

### Endpoint principali
- `GET /health` — stato GPU/CPU, modelli in memoria, flag `localMode` e `preloading`
- `POST /heartbeat` — mantiene attivo il server locale finché la scheda StemForge è aperta
- `POST /api/shutdown` — spegne il server locale (attivo solo con `IDLE_SHUTDOWN_SEC > 0` e richieste da `127.0.0.1` / `::1`)
- `POST /api/separate` — carica WAV/MP3/FLAC e separa in 4 o 6 stem
- `POST /api/youtube` — scarica audio stereo originale via `yt-dlp` e separa
- `GET /api/jobs/{job_id}/{stem}.wav` — scarica gli stem PCM WAV risultanti

### Variabili d'ambiente

| Variabile | Default | Descrizione |
| --- | --- | --- |
| `STAGE1_MODEL` | `model_bs_roformer_ep_317_sdr_12.9755.ckpt` | Modello dedicato Stadio 1 (Voce / Strumentale) |
| `STAGE2_MODEL` | `BS-Roformer-SW.ckpt` | Modello Stadio 2 alta qualità (6 stem) |
| `FAST_STAGE2_MODEL` | `htdemucs_6s.yaml` | Modello Stadio 2 veloce (6 stem) |
| `PRELOAD_MODELS` | `1` | Precarica i modelli in memoria all'avvio |
| `PRELOAD_FAST_ONLY` | `0` | Se `1`, precarica solo Stadio 1 + HTDemucs (ideale per PC consumer; `BS-Roformer-SW` si carica on-demand) |
| `IDLE_SHUTDOWN_SEC` | `0` | Secondi di inattività prima dello spegnimento automatico (`600` in modalità PC locale; `0` = sempre acceso) |
| `JOB_TTL_SEC` | `1800` | Pulizia automatica dei WAV temporanei (30 min) |
| `STEMFORGE_API_KEY` | *(vuoto)* | Token Bearer opzionale per proteggere gli endpoint su server pubblici |
