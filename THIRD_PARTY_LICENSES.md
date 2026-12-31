# Third-Party Licenses & Open-Source Attributions

StemForge is released under the **MIT License** (see [LICENSE](./LICENSE)).
This application integrates and downloads at runtime several open-source libraries, fonts, and machine-learning models. Their respective licenses and attributions are listed below.

---

## 1. Frontend & Audio Libraries (Bundled / npm Dependencies)

### VexFlow (`vexflow`)
- **Repository:** https://github.com/vexflow/vexflow
- **License:** **MIT License**
- **Music Fonts:** Bundles **Bravura** / SMuFL notation glyphs licensed under the **SIL Open Font License 1.1 (OFL-1.1)** (Steinberg Media Technologies GmbH).
- **Usage:** Interactive SVG rendering of standard musical notation, guitar/bass tablature, and drum percussion staves.

### Hugging Face Transformers.js (`@huggingface/transformers`)
- **Repository:** https://github.com/huggingface/transformers.js
- **License:** **Apache License 2.0**
- **Usage:** Client-side execution of Whisper speech-to-text models with word-level timestamps directly in the browser.

### ONNX Runtime Web (`onnxruntime-web`)
- **Repository:** https://github.com/microsoft/onnxruntime
- **License:** **MIT License**
- **Usage:** Browser WebGPU / WebAssembly inference for audio stem separation and musical note transcription models.

### BreezyStack LameJS (`@breezystack/lamejs`)
- **Repository:** https://github.com/shijinyu/lamejs (derived from LAME / `lamejs`)
- **License:** **GNU Lesser General Public License v3.0 (LGPL-3.0)**
- **Notice:** Used unmodified as an external npm dependency (`@breezystack/lamejs`) solely for client-side MP3 audio encoding (`128–320 kbps`). Users may freely replace or relink this library in accordance with LGPL-3.0 terms.

### React (`react`, `react-dom`), Vite (`vite`), Tailwind CSS (`tailwindcss`), Lucide Icons (`lucide-react`)
- **Licenses:** **MIT License** (Lucide: **ISC License**).

---

## 2. Open-Source AI Models (Downloaded On-Demand into Browser Cache / Local PC)

> **Note:** StemForge does **not** redistribute neural network weights in its source repository. Weights are fetched directly by the user's browser or local PC installer from public Hugging Face / GitHub mirrors.

### Spotify Basic Pitch (`spotify/basic-pitch` — `nmp.onnx`)
- **Repository:** https://github.com/spotify/basic-pitch
- **ONNX Mirrors:** `ossia-music/basic-pitch-onnx`, `AEmotionStudio/basic-pitch-onnx-models`
- **License:** **Apache License 2.0**
- **Usage:** Polyphonic audio-to-MIDI note & pitch estimation in the browser.

### OpenAI Whisper (`openai/whisper` — `onnx-community/whisper-tiny_timestamped`, `onnx-community/whisper-base_timestamped`)
- **Repository:** https://github.com/openai/whisper
- **ONNX Conversions:** `onnx-community` on Hugging Face
- **License:** **MIT License**
- **Usage:** Word-level synchronized vocal lyrics transcription (Karaoke teleprompter & LRC export).

### BS-RoFormer-SW 6-Stem (`jarredou/BS-ROFO-SW-Fixed`, `elicwhite/bs-roformer-sw-6stem-onnx`)
- **License:** **MIT License**
- **Usage:** 6-stem neural audio source separation (Vocals, Drums, Bass, Guitar, Piano, Other).

### Meta HTDemucs 6-Stem (`facebookresearch/demucs`)
- **ONNX Mirrors:** `kramp/htdemucs-6s-webgpu-onnx`, `StemSplitio/htdemucs-6s-onnx`
- **License:** **MIT License**
- **Usage:** Hybrid Transformer Demucs 6-stem neural audio separation.

### UVR MDX-Net (`Anjok07/ultimatevocalremovergui`, `kuielab`, `ArtyomSubDiv/UVR_MDX_NET_Inst_HQ_5_FT_Metal`)
- **License:** **MIT License** (Ultimate Vocal Remover framework & community fine-tunes)
- **Usage:** Dedicated Stage-1 Vocal / Instrumental isolation.

---

## 3. Optional Local PC Engine (`/backend/`)

When a user voluntarily installs the on-demand Local PC AI Engine on their own machine, the installer creates an isolated Python virtual environment using open-source packages including:
- **FastAPI / Uvicorn** (MIT / BSD-3-Clause)
- **PyTorch** (BSD-3-Clause)
- **python-audio-separator** (`nomadkaraoke/python-audio-separator`, MIT)
- **SoundFile / Librosa / NumPy / SciPy** (BSD / ISC)
