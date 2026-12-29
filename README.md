# StemForge — Separazione Audio AI & Mixer Web

Applicazione web leggera, responsive e pronta per **GitHub Pages** per separare tracce audio in 4 stem (**Voce**, **Batteria**, **Basso**, **Strumenti**), mixarle in tempo reale con forme d'onda interattive, applicare effetti **EQ** e **Riverbero** ed esportare le singole tracce o il mix completo in **WAV stereo 16-bit**.

Tutta l'elaborazione audio gira direttamente nel browser tramite **Web Audio API** (`AudioContext`, `OfflineAudioContext`, `BiquadFilterNode`, `ConvolverNode`, `AnalyserNode`).

---

## Funzionalità principali

- **Separazione spettrale nel browser (STFT 2048)**: combina filtraggio armonico-percussivo (HPSS), decomposizione stereo Mid/Side e maschere morbide Wiener con ricostruzione overlap-add fedele al mix originale.
- **Sorgenti audio flessibili**:
  - **Link YouTube**: player integrato con cattura audio diretta dalla scheda del browser (`getDisplayMedia`), registrazione da ingresso/loopback, supporto a un endpoint estrattore personale opzionale, oppure estrazione diretta quando avviata con il server Node incluso (`npm run dev`).
  - **File locali**: drag & drop di MP3, WAV, FLAC, M4A e OGG.
  - **Tracce Demo Studio**: 3 brani multitraccia generati via `OfflineAudioContext` per testare subito mixer, FX ed esportazione.
- **Forme d'onda interattive HiDPI**: scrubbing preciso con clic e trascinamento, timeline master, **Loop A–B** e controllo velocità (`0.75×` – `1.25×`).
- **Mixer multitraccia**: Volume in dB, **Mute (M)**, **Solo (S)**, Panoramica Stereo, Mandata Riverbero e misuratori RMS in tempo reale per ogni stem.
- **Processore Effetti (EQ & Riverbero)**:
  - Equalizzatore a 3 bande (`120 Hz`, `1.2 kHz`, `7.5 kHz`) per singolo stem e sul bus Master, con curva di risposta in frequenza calcolata dai filtri Web Audio e analizzatore di spettro FFT live.
  - Riverbero Convolver stereo con 4 spazi acustici procedurali (*Studio Intimo*, *Sala Concerti*, *Plate Vintage*, *Spazio Ambient*), Mix Wet, Decadimento e Damping.
  - Preset rapidi (*Mix Originale*, *Strumentale*, *Solo Voce*, *Sezione Ritmica*, *Spazio Ambient*).
- **Esportazione WAV offline**: scarica ogni singola traccia separata (dry o con FX attivi) oppure il mix completo in PCM Stereo 16-bit.

---

## Scorciatoie da tastiera

| Tasto | Azione |
| --- | --- |
| `Spazio` | Play / Pausa |
| `1` – `4` | Mute Voce / Batteria / Basso / Strumenti |
| `Shift` + `1` – `4` | Solo Voce / Batteria / Basso / Strumenti |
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
