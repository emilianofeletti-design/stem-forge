# StemForge — Separazione Audio AI & Mixer Web

Applicazione web leggera, responsive e pronta per **GitHub Pages** per separare tracce audio fino a **10 stem professionali** (**Voce, Cassa, Rullante/Tom, Piatti/Hi-Hat, Basso, Chitarra Ritmica L, Chitarra Ritmica R, Chitarra Solista, Piano/Tastiere, Altri Strumenti**) con **Traccia Click** sincronizzata, mixarle in tempo reale con forme d'onda interattive, applicare **EQ Parametrico a 6 bande**, **Pitch/Tonalità** e **Riverbero**, ed esportare le singole tracce o il mix completo in **WAV stereo 16-bit**.

Tutta l'elaborazione audio gira direttamente nel browser tramite **Web Audio API** (`AudioContext`, `AudioWorkletNode`, `OfflineAudioContext`, `BiquadFilterNode`, `ConvolverNode`, `AnalyserNode`).

---

## Funzionalità principali

- **4 Motori di separazione AI & DSP nel browser (predefinito: 4 Stem con Cascata Pro)**:
  - **Cascata Pro (predefinito — pipeline sequenziale a 2 stadi stile MVSEP/UVR5)**:
    - **Stadio 1 (Voce / Strumentale dedicato)**: isola la voce tramite **UVR MDX-Net** (`UVR-MDX-NET-Voc_FT` 66 MB, `UVR_MDX_NET_Inst_HQ_5_FT_Metal` 59 MB per chitarre distorte, oppure **Ensemble coerente in fase** di entrambi, con Denoise automatico su WebGPU) generando uno strumentale privo di voce (`Strumentale = Mix − Voce`).
    - **Stadio 2 (Strumenti su base senza voce)**: esegue **BS-RoFormer-SW 6-Stem** *esclusivamente* sullo strumentale pulito dello Stadio 1, evitando il rientro vocale nelle chitarre e riassorbendo le armoniche residue di chitarra (conservazione dell'energia).
  - **BS-RoFormer 6-Stem (passata singola)**: esegue direttamente **BS-RoFormer-SW 6-Stem** (`elicwhite/bs-roformer-sw-6stem-onnx` / `jarredou/BS-ROFO-SW-Fixed`, ~336 MB in cache OPFS).
  - **HTDemucs 6-Stem**: rete neurale alternativa **Meta HTDemucs 6-Stem** in ONNX (~136–272 MB in cache OPFS).
  - **Modalità 4 → 6 / 8 / 10 Stem (ri-separazione istantanea)**:
    - **4 Stem (predefinito)**: Voce, Batteria, Basso, Strumenti.
    - **6 Stem**: Voce, Batteria, Basso, **Chitarra**, **Piano & Tastiere**, Altri Strumenti.
    - **8 Stem**: 6 Stem + scomposizione della batteria neurale in **Cassa (Kick)**, **Rullante & Tom** e **Piatti & Hi-Hat**.
    - **10 Stem Pro**: 8 Stem + scomposizione spaziale della chitarra neurale in **Chitarra Ritmica L**, **Chitarra Ritmica R** e **Chitarra Solista**.
  - **Motore DSP Veloce**: filtro spettrale immediato (~2 s, zero download) attivabile in qualsiasi momento. Cambiare tra 4/6/8/10 stem sullo stesso brano riutilizza istantaneamente gli stem neurali già calcolati in memoria.
- **Sorgenti audio flessibili**:
  - **Link YouTube con cattura PCM Stereo lossless**: il player YouTube integrato preseleziona automaticamente la scheda corrente (`preferCurrentTab`), avvia il video da 0:00 e registra in **PCM Stereo non compresso** via Web Audio `AudioWorklet` (evitando il downmix mono di Opus su Chrome), fermandosi automaticamente a fine brano. Supporta anche ingresso audio/loopback, endpoint estrattore opzionale o server Node locale (`npm run dev`).
  - **File locali**: drag & drop di MP3, WAV, FLAC, M4A e OGG.
- **Forme d'onda interattive HiDPI**: scrubbing preciso con clic e trascinamento, timeline master, **Loop A–B**, controllo velocità (`0.75×` – `1.25×`) e trasposizione rapida in semitoni dalla barra transport.
- **Mixer multitraccia**: Volume in dB, **Mute (M)**, **Solo (S)**, Panoramica Stereo, Mandata Riverbero e misuratori RMS in tempo reale per ogni stem.
- **Processore Effetti (EQ Parametrico, Pitch & Riverbero)**:
  - **EQ Parametrico professionale a 6 bande** (per singolo stem e bus Master) con grafico interattivo a nodi trascinabili, analizzatore di spettro FFT live, **Solo Frequenza** (ascolto isolato della banda a 24 dB/ottava tramite icona cuffie o `Alt`+trascina sul nodo), 7 tipi di filtro per banda (*Bell*, *Low Shelf*, *High Shelf*, *High-Pass*, *Low-Pass*, *Band-Pass*, *Notch*), controllo frequenza (`20 Hz – 20 kHz`), Gain (`±18 dB`), Q (`0.3 – 18`), bypass globale/per banda e preset dedicati (inclusi *Cassa Sub & Click* e *Chitarra Solista*).
  - **Tonalità & Pitch Shifter in tempo reale**: spostamento da `-12` a `+12` semitoni, accordatura fine `±50 cent` con preset **432 Hz (`-32 ct`)**, modalità **Preserva Tempo** (AudioWorklet granulare a tempo indipendente) e modalità **Vinile** (varispeed).
  - **Riverbero Convolver stereo**: 4 spazi acustici procedurali (*Studio Intimo*, *Sala Concerti*, *Plate Vintage*, *Spazio Ambient*), Mix Wet, Decadimento e Damping.
  - Preset rapidi (*Mix Originale*, *Strumentale*, *Solo Voce*, *Sezione Ritmica*, *Senza Batteria*, *Senza Chitarre*, *Solo Chitarre*, *Spazio Ambient*).
- **Traccia Click (Metronomo sincronizzato)**: rilevamento automatico di **BPM** e fase del primo battito, waveform dedicata sincronizzata agli stem, **Tap Tempo**, `÷2` / `×2`, metro (`4/4`, `3/4`, `6/8`, `2/4`, `5/4`, `7/8`), suddivisioni `1/4` o `1/8`, 3 timbri (*Legno/Rim*, *DAW Digitale*, *Campanaccio*), allineamento fine in ms + tasto **Imposta 1 qui**, Pan rapido `L/C/R` per IEM dal vivo e bus dry escluso dal Pitch Shifter.
- **Esportazione WAV offline**: scarica ogni singola traccia separata (dry o con EQ, Pitch, Pan, Riverbero e velocità attivi), la **Traccia Click** isolata oppure il **Mix Completo (+ Click se attivo)** in PCM Stereo 16-bit.

---

## Scorciatoie da tastiera

| Tasto | Azione |
| --- | --- |
| `Spazio` | Play / Pausa |
| `C` | Attiva / disattiva Traccia Click |
| `1` – `9`, `0` | Mute tracce attive (fino a 10 stem) |
| `Shift` + `1` – `0` | Solo tracce attive |
| `←` / `→` | Indietro / Avanti di 5 secondi |

---

## Sviluppo locale

Requisiti: **Node.js 20+**

```bash
# Installa le dipendenze
npm install

# Avvia in sviluppo (con server locale Express + Vite su http://localhost:3000)
npm run dev

# Verifica TypeScript
npm run lint

# Crea la build statica nella cartella dist/
npm run build

# Anteprima locale della build statica
npm run preview
```

---

## Pubblicazione su GitHub Pages (automatica con GitHub Actions)

Il progetto include già:
- `vite.config.ts` configurato con `base: './'` (percorsi relativi compatibili con qualsiasi sottocartella `username.github.io/repo/`).
- `public/.nojekyll` per evitare interferenze di Jekyll.
- `.github/workflows/deploy.yml` per compilare e pubblicare automaticamente `dist/` ad ogni push su `main` o `master`.

### Passaggi su GitHub

1. Carica questo repository su GitHub.
2. Vai in **Settings → Pages** del repository.
3. In **Build and deployment → Source**, seleziona **GitHub Actions**.
4. Esegui un push sul branch `main` (oppure avvia manualmente il workflow dalla scheda **Actions → Deploy to GitHub Pages → Run workflow**).
5. Al termine della build l'app sarà online al link pubblico di GitHub Pages.

> **Nota sui link YouTube su GitHub Pages statico**: poiché GitHub Pages ospita solo file statici e YouTube blocca il download diretto via CORS dal browser, su GitHub Pages puoi riprodurre il video dal player integrato e cliccare **Cattura audio dalla scheda** (su Chrome/Edge, spuntando *"Condividi anche l'audio della scheda"*), oppure configurare un tuo endpoint estrattore compatibile CORS in **API opzionale**, oppure caricare file audio locali.

---

## Server AI Locale On-Demand o Cloud GPU (`/backend/`) — modelli sempre caldi in memoria

Per evitare download pesanti e limiti di calcolo nel browser, StemForge supporta un server Python FastAPI (`python-audio-separator`) che mantiene i modelli neurali (**BS-RoFormer ep_317**, **BS-RoFormer-SW 6-Stem**, **HTDemucs 6-Stem**, **UVR MDX-Net**) **caldi in RAM/VRAM**. Il frontend statico su **GitHub Pages** resta invariato.

### Opzione A — PC Locale On-Demand per ogni utente (€0, consigliato)

Ogni utente può usare il proprio PC **senza PowerShell e senza servizi all'avvio**:

1. Apri StemForge, scegli il motore **Server AI (GPU)** e clicca **Installa Windows (.bat)** / **Mac (.command)** / **Linux (.sh)**.
2. Avvia il file scaricato con **doppio clic una sola volta**: crea un ambiente Python isolato nella cartella utente (senza permessi di amministratore), rileva automaticamente eventuale GPU NVIDIA (oppure imposta automaticamente la pipeline veloce multi-core **UVR MDX-Net → HTDemucs** su PC con grafica condivisa/integrata), registra il protocollo `stemforge://` e **non aggiunge nulla all'avvio del PC**.
3. Da quel momento, quando apri il sito clicca **Avvia Server Locale** (`stemforge://start`): il server parte silenziosamente su `http://localhost:8000` e il sito si collega in automatico.
4. Quando chiudi la scheda di StemForge, il server si **spegne da solo dopo 10 minuti di inattività** (oppure subito col tasto **Spegni**), liberando tutta la RAM/GPU.
5. **Disinstallazione completa 1-clic**: dal pannello **Server AI (GPU) → Disinstalla** scarica lo script `Disinstalla-StemForge` (doppio clic per arrestare il server e rimuovere protocollo `stemforge://`, ambiente Python e **tutti i modelli AI** dal disco), oppure clicca **Svuota cache modelli** per liberare anche i modelli salvati nel browser (OPFS).

*(Gli stessi script di installazione e disinstallazione sono presenti anche in `backend/local/`.)*

### Opzione B — Cloud GPU Serverless (Modal.com, €0 entro i $30/mese di credito)

Ideale per usare StemForge da qualsiasi dispositivo (anche telefono) con separazioni in **~10–15 s su GPU L4**:
```bash
pip install modal && modal setup
modal deploy backend/modal_app.py
```

### Opzione C — Docker / Server dedicato / RunPod / Vast.ai

```bash
docker compose -f backend/docker-compose.yml up -d --build
```

Inserisci l'URL del server in **Server AI (GPU)** (con eventuale `STEMFORGE_API_KEY`) e premi **Verifica**. Tutti i dettagli sono in [backend/README_BACKEND.md](./backend/README_BACKEND.md).

---

## Licenza e Modelli Open Source

Distribuito con licenza **MIT**. Vedi il file [LICENSE](./LICENSE) per i dettagli.

Modelli e runtime open-source utilizzati lato client:
- **UVR MDX-Net (`Voc_FT` / `Inst_HQ_5_FT_Metal`)** (Ultimate Vocal Remover — Anjok07 & aufr33, architettura kuielab MDX-Net, mirror `aaatmy/uvr-mdx-net-onnx` e fine-tune `ArtyomSubDiv/UVR_MDX_NET_Inst_HQ_5_FT_Metal`)
- **BS-RoFormer-SW 6-Stem** (`jarredou/BS-ROFO-SW-Fixed`, esportazione ONNX FP16 da `elicwhite/bs-roformer-sw-6stem-onnx`, MIT)
- **HTDemucs 6-Stem** (Meta Research `facebookresearch/demucs`, esportazioni ONNX `kramp/htdemucs-6s-webgpu-onnx` e `StemSplitio/htdemucs-6s-onnx`, MIT)
- **ONNX Runtime Web** (`microsoft/onnxruntime`, MIT)
