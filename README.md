# StemForge — Separazione Audio AI & Mixer Web

Applicazione web leggera, responsive e pronta per **GitHub Pages** per separare tracce audio fino a **10 stem professionali** (**Voce, Cassa, Rullante/Tom, Piatti/Hi-Hat, Basso, Chitarra Ritmica L, Chitarra Ritmica R, Chitarra Solista, Piano/Tastiere, Altri Strumenti**) con **Traccia Click** sincronizzata, mixarle in tempo reale con forme d'onda interattive, applicare **EQ Parametrico a 6 bande**, **Pitch/Tonalità** e **Riverbero**, ed esportare le singole tracce o il mix completo in **WAV stereo 16-bit**.

Tutta l'elaborazione audio gira direttamente nel browser tramite **Web Audio API** (`AudioContext`, `AudioWorkletNode`, `OfflineAudioContext`, `BiquadFilterNode`, `ConvolverNode`, `AnalyserNode`).

---

## Funzionalità principali

- **Motore di separazione AI Neurale (HTDemucs 6-Stem) + Veloce (DSP)**:
  - **AI Neurale HTDemucs 6-Stem (predefinito)**: esegue la rete neurale **Meta HTDemucs 6-Stem** direttamente nel browser tramite `onnxruntime-web` (**WebGPU** o **WASM**, compatibile al 100% con GitHub Pages) con salvataggio permanente in **Cache API** dopo il primo download. Isola con qualità da studio voce, batteria, basso, **chitarra**, **piano** e altri strumenti anche su brani metal/rock dal vivo complessi.
  - **Modalità 4 / 6 / 8 / 10 Stem Pro**:
    - **4 Stem**: Voce, Batteria, Basso, Strumenti.
    - **6 Stem**: Voce, Batteria, Basso, **Chitarra**, **Piano & Tastiere**, Altri Strumenti.
    - **8 Stem**: 6 Stem + scomposizione della batteria neurale in **Cassa (Kick)**, **Rullante & Tom** e **Piatti & Hi-Hat**.
    - **10 Stem Pro**: 8 Stem + scomposizione spaziale della chitarra neurale in **Chitarra Ritmica L**, **Chitarra Ritmica R** e **Chitarra Solista**.
  - **Motore Veloce (DSP)**: filtro spettrale immediato (~2 s, zero download) attivabile in qualsiasi momento. Cambia modalità al volo sul brano già caricato riutilizzando istantaneamente gli stem neurali in memoria.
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

## Licenza

Distribuito con licenza **MIT**. Vedi il file [LICENSE](./LICENSE) per i dettagli.
