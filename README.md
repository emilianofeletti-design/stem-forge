# StemForge — Separazione Audio AI, DAW Mixer & Trascrizione Musicale

Applicazione web desktop-first stile **DAW**, leggera e pronta per **GitHub Pages**, per separare brani audio fino a **10 stem professionali** (**Voce, Cassa, Rullante/Tom, Piatti/Hi-Hat, Basso, Chitarra Ritmica L, Chitarra Ritmica R, Chitarra Solista, Piano/Tastiere, Altri Strumenti**), ritagliare tratti precisi Inizio–Fine, generare una **Traccia Click** sincronizzata dalla batteria isolata, mixare in tempo reale con **EQ Parametrico 6 bande**, **Compressore Dinamico**, **Pitch/Tonalità** e **Riverbero**, **trascrivere spartiti, tablature chitarra/basso/batteria e testo karaoke sincronizzato**, ed esportare in **MP3 (default)** o **WAV (16/24-bit)**.

Zero server cloud: tutta l'elaborazione gira localmente nel browser (**Web Audio API** + **ONNX Runtime Web**) oppure tramite il **Motore PC Locale (AI)** on-demand sul proprio computer.

---

## Funzionalità principali

### 1. Separazione Audio AI & DSP (4 → 6 / 8 / 10 Stem)
- **Motore PC Locale (AI) on-demand (consigliato, €0)**:
  - Installazione guidata con doppio clic (`Installa Windows (.bat)` / Mac `.command` / Linux `.sh`): installa un ambiente Python isolato nella cartella utente senza servizi all'avvio.
  - Si avvia e si spegne direttamente dall'app tramite il protocollo `stemforge://` (spegnimento automatico dopo inattività per liberare RAM/GPU).
  - Pipeline **BS-RoFormer ×2**, **Cascata Veloce (2-Pass)** e **HTDemucs 1-Pass CPU**.
- **Motori AI direttamente nel browser (ONNX Runtime Web / WebGPU / WASM)**:
  - **Cascata Veloce / Cascata Max**: Stadio 1 **UVR MDX-Net** (`Voc_FT` / `Inst_HQ_5_FT_Metal`) + Stadio 2 **BS-RoFormer-SW 6-Stem**.
  - **HTDemucs 6-Stem** in cache OPFS.
  - **Motore DSP Veloce**: separazione spettrale immediata (~2 s, zero download).
- **Modalità espandibili istantaneamente**:
  - **4 Stem**: Voce, Batteria, Basso, Strumenti.
  - **6 Stem**: + Chitarra e Piano/Tastiere.
  - **8 Stem**: + scomposizione Batteria in **Cassa**, **Rullante & Tom** e **Piatti & Hi-Hat**.
  - **10 Stem Pro**: + scomposizione spaziale Chitarra in **Ritmica L**, **Ritmica R** e **Solista**.

### 2. Sorgenti Audio & Ritaglio Inizio–Fine
- **File locali**: drag & drop diretto sulla timeline o caricamento di MP3, WAV, FLAC, M4A e OGG.
- **YouTube & Cattura PCM Stereo lossless**: player sincronizzato con registrazione PCM Stereo via `AudioWorklet` oppure ingresso audio / altra scheda.
- **Ritaglio Inizio–Fine prima della separazione**: seleziona esattamente un ritornello, un assolo o un intervallo sulla forma d'onda con anteprima audio dedicata e maniglie `Inizio` / `Fine`.

### 3. Interfaccia DAW Desktop (Timeline + Console Mixer Verticale)
- **Arrangement Multitraccia**: righello battute/tempo con **Loop A–B**, forme d'onda HiDPI cliccabili, controllo velocità (`0.75×` – `1.25×`) e trasposizione rapida in semitoni.
- **Console Mixer Verticale (MCP)**: fader verticali con scala dB, VU meter stereofonici live, Pan, Mandata Riverbero e pulsanti rapidi di bypass **`EQ` / `CMP` / `FX`** direttamente su ogni traccia e sul Master.
- **EQ Parametrico 6 bande** (per traccia e Master) con analizzatore FFT live, nodi trascinabili, 7 tipi di filtro, **Solo Frequenza** e preset dedicati.
- **Compressore Dinamico** (per traccia e Master) con Soglia, Rapporto, Attacco, Rilascio, Knee, Make-up Gain, misuratore di Gain Reduction (GR) in tempo reale e preset studio.
- **Pitch Shifter & Riverbero Convolver stereo**: spostamento `±12` semitoni + accordatura fine `±50 ct` (preset **432 Hz**), modalità **Preserva Tempo** o **Vinile**, e 4 spazi riverbero (*Studio*, *Sala*, *Plate*, *Ambient*).
- **Traccia Click su richiesta**: generata analizzando direttamente lo stem **Batteria pulita** per rilevare BPM e beat dinamici (con opzione *Segui Batteria* o *Griglia Fissa*), Tap Tempo, metro, suddivisioni, timbri e Pan `L/C/R` per monitoraggio live IEM.

### 4. Trascrizione Spartito, Tablatura Editabile & Testo Karaoke
- **Singola traccia o intero brano**:
  - **Note & Polifonia** (Chitarra, Basso, Piano, Voce, Strumenti): **Spotify Basic Pitch** (`nmp.onnx`, ~250 KB) eseguito nel browser via `onnxruntime-web`, con fallback DSP offline.
  - **Batteria**: rilevamento multi-banda / sub-stem per Cassa, Rullante, Tom, Hi-Hat e Crash con notazione percussiva dedicata.
  - **Tablature ergonomiche**: algoritmo di diteggiatura automatico per **Chitarra 6 corde** (*Standard*, *Drop D*, *Eb*) e **Basso 4/5 corde**.
- **Editor interattivo VexFlow (SVG)**:
  - Evidenziazione live della battuta durante la riproduzione e modalità espansa a schermo intero.
  - Clicca qualsiasi nota o tasto per modificare **altezza (±1 semitono)**, **spostare su corda adiacente mantenendo la stessa nota**, **cambiare pezzo batteria**, **regolare durata**, **eliminare note fantasma** (con Annulla), oppure regola in tempo reale **Griglia (1/4, 1/8, 1/16)** e **Sensibilità** senza rilanciare l'AI.
- **Testo sincronizzato sulla Voce (Karaoke)**:
  - **OpenAI Whisper** nel browser (`@huggingface/transformers`) eseguito direttamente sullo stem Voce isolata con timestamp parola per parola (multilingua, incluso Italiano).
  - Teleprompter che scorre in sincronia con il brano, clicca una parola per saltare a quel punto, oppure clicca **Modifica** per correggere il testo inline.
- **Esportazione trascrizioni**: **MIDI multi-traccia (`.mid`)**, **MusicXML 4.0 (`.musicxml`)** apribile in MuseScore, Guitar Pro, TuxGuitar e REAPER, **Karaoke LRC (`.lrc`)** e **Stampa / PDF**.

### 5. Esportazione Audio Offline (MP3 di default + Opzioni Avanzate)
- **MP3 (320 kbps)** predefinito direttamente nel browser senza server per il Mix Completo (+ Click se attivo), ogni singolo stem e la traccia Click.
- **Opzioni avanzate**: scelta formato **MP3** (`128 / 192 / 256 / 320 kbps`) o **WAV Lossless** (`16-bit CD` / `24-bit Studio`), frequenza di campionamento (`Originale`, `44.1 kHz`, `48 kHz`), inclusione FX (EQ/Compressore/Pitch/Pan/Riverbero) e **Normalizzazione picco (-0.5 dBFS)**.

---

## Scorciatoie da tastiera

| Tasto | Azione |
| --- | --- |
| `Spazio` | Play / Pausa |
| `C` | Attiva / genera / disattiva Traccia Click |
| `1` – `9`, `0` | Mute tracce attive (fino a 10 stem) |
| `Shift` + `1` – `0` | Solo tracce attive |
| `←` / `→` | Indietro / Avanti di 5 secondi |
| `Esc` | Chiude finestre sorgente, ritaglio o vista espansa |

---

## Sviluppo locale

Requisiti: **Node.js 20+**

```bash
# Installa le dipendenze
npm install

# Avvia in sviluppo (http://localhost:3000)
npm run dev

# Verifica TypeScript
npm run lint

# Crea la build statica nella cartella dist/
npm run build

# Anteprima locale della build statica
npm run preview
```

---

## Pubblicazione su GitHub Pages

Il progetto è preconfigurato per **GitHub Pages** (`base: './'` in `vite.config.ts`, `public/.nojekyll` e workflow `.github/workflows/deploy.yml`).
In **Settings → Pages → Source** seleziona **GitHub Actions** e fai push su `main`.

---

## Licenza e Attribuzioni Open Source

StemForge è distribuito con licenza **MIT**. Vedi [LICENSE](./LICENSE).

Tutte le librerie, i font musicali e i modelli AI open-source di terze parti utilizzati nel progetto (inclusi **VexFlow** MIT, **Spotify Basic Pitch** Apache-2.0, **Hugging Face Transformers.js** Apache-2.0, **OpenAI Whisper** MIT, **@breezystack/lamejs** LGPL-3.0, **ONNX Runtime Web** MIT, **UVR MDX-Net**, **BS-RoFormer-SW** e **HTDemucs**) sono documentati con le rispettive licenze complete in [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).
