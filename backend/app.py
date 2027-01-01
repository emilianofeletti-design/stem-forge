"""
StemForge AI Separation Server (FastAPI + python-audio-separator)

Keeps state-of-the-art neural models (BS-RoFormer / UVR MDX-Net / HTDemucs)
preloaded HOT in GPU VRAM / RAM so every separation runs in ~5-15 seconds on GPU
with zero browser downloads and zero WebGPU crashes.

Default two-stage MVSEP/UVR5 cascade:
  Stage 1: Dedicated vocal/instrumental separator (default: UVR-MDX-NET-Voc_FT.onnx
           or model_bs_roformer_ep_317_sdr_12.9755.ckpt on GPU)
  Stage 2: 6-stem instrument separator on the vocal-free instrumental
           (default: BS-Roformer-SW.ckpt or htdemucs_6s.yaml)
"""

from __future__ import annotations

import asyncio
import gc
import importlib.util
import inspect
import os
import re
import shutil
import signal
import socket
import threading
import time
import traceback
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable, Dict, List, Optional
from urllib.parse import urlparse

import numpy as np
import soundfile as sf
from audio_separator.separator import Separator
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask


class FastFileResponse(FileResponse):
    """Uses 1 MB chunks instead of Starlette's 64 KB default (~4x faster localhost WAV transfer)."""
    chunk_size = 1024 * 1024

MODEL_DIR = Path(os.getenv("MODEL_DIR", "./models")).resolve()
JOBS_DIR = Path(os.getenv("JOBS_DIR", "/tmp/stemforge_jobs")).resolve()
JOB_TTL_SEC = int(os.getenv("JOB_TTL_SEC", "7200"))
PRELOAD_MODELS = os.getenv("PRELOAD_MODELS", "1") == "1"
PRELOAD_FAST_ONLY = os.getenv("PRELOAD_FAST_ONLY", "0") == "1"
IDLE_SHUTDOWN_SEC = int(os.getenv("IDLE_SHUTDOWN_SEC", "0"))
API_KEY = os.getenv("STEMFORGE_API_KEY", "").strip()
OUTPUT_SAMPLE_RATE = 44100

STAGE1_MODEL = os.getenv(
    "STAGE1_MODEL", "model_bs_roformer_ep_317_sdr_12.9755.ckpt"
)
STAGE2_MODEL = os.getenv("STAGE2_MODEL", "BS-Roformer-SW.ckpt")
FAST_STAGE2_MODEL = os.getenv("FAST_STAGE2_MODEL", "htdemucs_6s.yaml")

ALLOWED_STEMS = {"vocals", "drums", "bass", "guitar", "piano", "other"}
DOWNLOADABLE_STEMS = ALLOWED_STEMS | {"other_4s", "guitarLead", "guitarL", "guitarR"}
ALLOWED_YT_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
}
JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")

MODEL_DIR.mkdir(parents=True, exist_ok=True)
JOBS_DIR.mkdir(parents=True, exist_ok=True)
HF_CACHE_DIR = (MODEL_DIR / "hf_cache").resolve()
HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("HF_HOME", str(HF_CACHE_DIR))
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")


def _detect_directml() -> tuple[bool, Optional[str]]:
    try:
        import onnxruntime as ort

        providers = ort.get_available_providers()
        if "DmlExecutionProvider" in providers:
            return True, "DmlExecutionProvider"
        if providers:
            return False, providers[0]
    except Exception:
        pass
    return False, None


def _detect_device() -> Dict[str, object]:
    has_dml, onnx_provider = _detect_directml()
    try:
        import torch

        if torch.cuda.is_available():
            return {
                "device": "cuda",
                "cuda": True,
                "directml": False,
                "onnxProvider": onnx_provider or "CUDAExecutionProvider",
                "gpuName": torch.cuda.get_device_name(0),
            }
        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return {
                "device": "mps",
                "cuda": False,
                "directml": False,
                "onnxProvider": onnx_provider,
                "gpuName": "Apple Silicon MPS",
            }
        # Ensure PyTorch uses multiple cores on CPU-only PCs without oversubscribing HT threads
        try:
            if torch.get_num_threads() < 2:
                torch.set_num_threads(max(1, (os.cpu_count() or 4) // 2))
        except Exception:
            pass
    except Exception:
        pass
    return {
        "device": "cpu",
        "cuda": False,
        "directml": has_dml,
        "onnxProvider": onnx_provider,
        "gpuName": "GPU Windows (DirectML)" if has_dml else None,
    }


_jobs_lock = threading.Lock()
_jobs_state: Dict[str, Dict[str, object]] = {}


def _cleanup_old_jobs() -> None:
    cutoff = time.time() - JOB_TTL_SEC
    with _jobs_lock:
        active_ids = {
            jid
            for jid, info in _jobs_state.items()
            if info.get("status") in ("queued", "running")
        }
        stale_ids = [
            jid
            for jid, info in _jobs_state.items()
            if info.get("status") not in ("queued", "running")
            and float(info.get("updatedAt", 0.0)) < cutoff
        ]
        for jid in stale_ids:
            _jobs_state.pop(jid, None)

    for entry in JOBS_DIR.iterdir():
        try:
            if entry.name == "_preload" or entry.name in active_ids:
                continue
            if entry.is_dir() and entry.stat().st_mtime < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
        except Exception:
            pass


def _make_separator(
    output_dir: Path, is_cpu: bool = True, use_directml: bool = False
) -> Separator:
    base_kwargs: Dict[str, object] = {
        "model_file_dir": str(MODEL_DIR),
        "output_dir": str(output_dir),
        "output_format": "WAV",
        "normalization_threshold": 0.98,
    }
    kwargs = dict(base_kwargs)
    # On CPU, Demucs shifts=1 + overlap=0.1 runs ~2.3x faster than default shifts=2 + overlap=0.25
    # while keeping all required keys (such as segment_size="Default") intact.
    # On Windows integrated/AMD/Intel GPUs, pass use_directml=True so ONNX models run on DirectML.
    try:
        sig = inspect.signature(Separator.__init__)
        param = sig.parameters.get("demucs_params")
        if param is not None:
            default_shifts = 1 if is_cpu else 2
            default_overlap = 0.1 if is_cpu else 0.25
            shifts = max(1, int(os.getenv("DEMUCS_SHIFTS", str(default_shifts))))
            overlap = float(os.getenv("DEMUCS_OVERLAP", str(default_overlap)))
            dp = dict(param.default) if isinstance(param.default, dict) else {}
            dp.setdefault("segment_size", "Default")
            dp.setdefault("segments_enabled", True)
            dp["shifts"] = shifts
            dp["overlap"] = max(0.05, min(0.5, overlap))
            kwargs["demucs_params"] = dp
        if use_directml and "use_directml" in sig.parameters:
            kwargs["use_directml"] = True
    except Exception:
        pass
    try:
        return Separator(**kwargs)
    except Exception as exc:
        if kwargs.pop("use_directml", None):
            print(f"[StemForge] DirectML init fallback ({exc}); retrying on CPU.", flush=True)
            try:
                return Separator(**kwargs)
            except Exception:
                pass
        print(f"[StemForge] Separator demucs_params fallback ({exc}); using defaults.", flush=True)
        return Separator(**base_kwargs)


class HotModelManager:
    """Keeps loaded Separator instances resident in GPU VRAM / RAM across requests."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._activity_lock = threading.Lock()
        self._instances: Dict[str, Separator] = {}
        self.device_info = _detect_device()
        self.last_activity_ts = time.monotonic()
        self.active_jobs = 0
        self.preloading = False

    def touch(self) -> None:
        with self._activity_lock:
            self.last_activity_ts = time.monotonic()

    def begin_job(self) -> None:
        with self._activity_lock:
            self.active_jobs += 1
            self.last_activity_ts = time.monotonic()

    def end_job(self) -> None:
        with self._activity_lock:
            self.active_jobs = max(0, self.active_jobs - 1)
            self.last_activity_ts = time.monotonic()

    def idle_seconds(self) -> float:
        with self._activity_lock:
            return max(0.0, time.monotonic() - self.last_activity_ts)

    @property
    def loaded_models(self) -> List[str]:
        return list(self._instances.keys())

    def get_or_load(self, model_filename: str, output_dir: Path) -> Separator:
        sep = self._instances.get(model_filename)
        if sep is None:
            # On CPU-only PCs (often 8 GB RAM), keep only 1 model loaded in RAM at a time
            # to avoid Windows pagefile thrashing or OOM crashes on long tracks.
            if self.device_info.get("device") == "cpu" and self._instances:
                self._instances.clear()
                gc.collect()
            sep = _make_separator(
                output_dir,
                is_cpu=(self.device_info.get("device") == "cpu"),
                use_directml=bool(self.device_info.get("directml")),
            )
            sep.load_model(model_filename=model_filename)
            self._instances[model_filename] = sep
        else:
            sep.output_dir = str(output_dir)
        # Critical: python-audio-separator copies output_dir into model_instance at load_model() time!
        # Without updating model_instance.output_dir too, preloaded models write into jobs/_preload/.
        model_inst = getattr(sep, "model_instance", None)
        if model_inst is not None:
            if hasattr(model_inst, "output_dir"):
                model_inst.output_dir = str(output_dir)
        return sep

    def preload(self, models: List[str]) -> None:
        scratch = JOBS_DIR / "_preload"
        scratch.mkdir(parents=True, exist_ok=True)
        self.preloading = True
        try:
            with self._lock:
                for name in models:
                    if name:
                        self.touch()
                        print(f"[StemForge] Preloading model into memory: {name}", flush=True)
                        self.get_or_load(name, scratch)
                        self.touch()
                        print(f"[StemForge] Ready: {name}", flush=True)
        finally:
            self.preloading = False
            self.touch()

    def run_separate(self, model_filename: str, input_path: Path, out_dir: Path) -> List[Path]:
        out_dir.mkdir(parents=True, exist_ok=True)
        self.touch()
        with self._lock:
            sep = self.get_or_load(model_filename, out_dir)
            rel_files = sep.separate(str(input_path))
            model_inst = getattr(sep, "model_instance", None)
            inst_out_dir = (
                Path(str(getattr(model_inst, "output_dir", out_dir)))
                if model_inst is not None
                else out_dir
            )
            sep_out_dir = Path(str(getattr(sep, "output_dir", out_dir)))
        self.touch()

        search_dirs: List[Path] = []
        for d in (out_dir, sep_out_dir, inst_out_dir, JOBS_DIR / "_preload", Path.cwd()):
            try:
                rd = d.resolve()
                if rd not in search_dirs:
                    search_dirs.append(rd)
            except Exception:
                pass

        paths: List[Path] = []
        for f in rel_files or []:
            raw = Path(f)
            found: Optional[Path] = None
            if raw.is_absolute() and raw.exists():
                found = raw
            else:
                for base_dir in search_dirs:
                    cand = base_dir / raw.name
                    if cand.exists():
                        found = cand
                        break
                    cand_rel = base_dir / raw
                    if cand_rel.exists():
                        found = cand_rel
                        break
            if found is not None:
                # Ensure file lives inside this job's out_dir so concurrent/cleanup ops stay isolated
                target = out_dir / found.name
                if found.resolve() != target.resolve():
                    shutil.move(str(found), str(target))
                    found = target
                paths.append(found)

        if not paths:
            # Final fallback: pick up any WAVs written directly into out_dir
            paths = sorted(p for p in out_dir.glob("*.wav") if p.is_file())

        print(
            f"[StemForge] run_separate({model_filename}) raw={rel_files} -> resolved={[p.name for p in paths]}",
            flush=True,
        )
        return paths


manager = HotModelManager()
_shutdown_stop_event = threading.Event()


def _trigger_graceful_shutdown() -> None:
    def _exit_soon() -> None:
        time.sleep(0.4)
        try:
            os.kill(os.getpid(), signal.SIGTERM)
        except Exception:
            os._exit(0)

    threading.Thread(target=_exit_soon, daemon=True).start()


def _idle_watchdog_loop() -> None:
    print(
        f"[StemForge] Auto-spegnimento locale attivo ({IDLE_SHUTDOWN_SEC}s di inattività).",
        flush=True,
    )
    while not _shutdown_stop_event.wait(15.0):
        if manager.preloading or manager.active_jobs > 0:
            manager.touch()
            continue
        if manager.idle_seconds() >= IDLE_SHUTDOWN_SEC:
            print(
                "[StemForge] Nessuna scheda StemForge attiva: spegnimento automatico per liberare RAM/GPU.",
                flush=True,
            )
            _trigger_graceful_shutdown()
            return


def _background_preload(models: List[str]) -> None:
    try:
        manager.preload(models)
    except Exception as exc:
        print(f"[StemForge] Preload warning (will retry lazily): {exc}", flush=True)


def _purge_all_temp_jobs() -> None:
    """Removes all temporary job folders and any stray files in _preload on startup/shutdown."""
    for entry in JOBS_DIR.iterdir():
        try:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
        except Exception:
            pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    _purge_all_temp_jobs()
    manager.touch()
    if IDLE_SHUTDOWN_SEC > 0:
        threading.Thread(target=_idle_watchdog_loop, daemon=True).start()
    if PRELOAD_MODELS:
        # In local on-demand mode, preload in a background thread so /health responds immediately
        # while models warm up; on cloud servers keep synchronous warm-up before serving.
        if PRELOAD_FAST_ONLY:
            # On CPU-only PCs, default pipeline is 1-Pass CPU (htdemucs_6s): preload ONLY that model
            # to cut RAM usage in half and prevent OOM on 8 GB laptops.
            models = [FAST_STAGE2_MODEL]
        else:
            models = [STAGE1_MODEL]
            if STAGE2_MODEL not in models:
                models.append(STAGE2_MODEL)
            if FAST_STAGE2_MODEL not in models:
                models.append(FAST_STAGE2_MODEL)

        if IDLE_SHUTDOWN_SEC > 0:
            threading.Thread(target=_background_preload, args=(models,), daemon=True).start()
        else:
            _background_preload(models)
    yield
    _shutdown_stop_event.set()
    _purge_all_temp_jobs()


app = FastAPI(title="StemForge Local AI Engine", version="1.2.8", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-Audio-Ext", "Content-Disposition"],
)


@app.middleware("http")
async def private_network_access_middleware(request: Request, call_next):
    # Allows HTTPS sites (e.g. GitHub Pages) to call http://localhost:8000 cleanly in Chrome/Edge
    response = await call_next(request)
    if (
        IDLE_SHUTDOWN_SEC > 0
        or request.method == "OPTIONS"
        or request.headers.get("access-control-request-private-network") == "true"
    ):
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


def _verify_api_key(authorization: Optional[str] = Header(default=None)) -> None:
    if not API_KEY:
        return
    expected = f"Bearer {API_KEY}"
    if authorization != expected:
        raise HTTPException(status_code=401, detail="API key non valida o mancante.")


def _classify_stem_name(filename: str) -> Optional[str]:
    lower = filename.lower()
    # Inspect parenthesized tags from right to left so the newest separation stage's stem tag always wins
    # (prevents "(Instrumental)" from Stage 1 from masking "(Drums)"/"(Bass)"/etc. in Stage 2).
    tags = [t.strip() for t in re.findall(r"\(([^)]+)\)", lower)]
    for tag in reversed(tags):
        if tag in ("drums", "drum"):
            return "drums"
        if tag == "bass":
            return "bass"
        if tag in ("guitar", "guitars"):
            return "guitar"
        if tag in ("piano", "keys"):
            return "piano"
        if tag == "other":
            return "other"
        if tag in ("vocals", "vocal"):
            return "vocals"
        if tag in ("instrumental", "no vocals", "no_vocals", "inst", "accompaniment"):
            return "instrumental"

    if lower.endswith("_drums.wav"):
        return "drums"
    if lower.endswith("_bass.wav"):
        return "bass"
    if lower.endswith("_guitar.wav"):
        return "guitar"
    if lower.endswith("_piano.wav"):
        return "piano"
    if lower.endswith("_other.wav"):
        return "other"
    if lower.endswith("_vocals.wav"):
        return "vocals"
    if lower.endswith("_instrumental.wav") or lower.endswith("_no_vocals.wav"):
        return "instrumental"
    return None


def _reabsorb_residual(
    target_path: Path, residual_path: Path, weight: float
) -> None:
    """Adds Stage 2 false-positive vocal harmonics back into guitar/other safely."""
    tgt, sr = sf.read(str(target_path), dtype="float32", always_2d=True)
    res, _ = sf.read(str(residual_path), dtype="float32", always_2d=True)
    n = min(len(tgt), len(res))
    if n > 0:
        tgt[:n] = np.clip(tgt[:n] + res[:n] * weight, -1.0, 1.0)
    sf.write(str(target_path), tgt, sr, subtype="PCM_16")


ProgressFn = Callable[[str, str, int], None]


def _process_job(
    input_wav: Path,
    job_id: str,
    pipeline: str,
    mode: str,
    on_progress: Optional[ProgressFn] = None,
    already_counted: bool = False,
) -> Dict[str, object]:
    if not already_counted:
        manager.begin_job()
    try:
        return _process_job_inner(input_wav, job_id, pipeline, mode, on_progress)
    finally:
        manager.end_job()


def _process_job_inner(
    input_wav: Path,
    job_id: str,
    pipeline: str,
    mode: str,
    on_progress: Optional[ProgressFn] = None,
) -> Dict[str, object]:
    def report(stage: str, label: str, percent: int) -> None:
        manager.touch()
        if on_progress is not None:
            on_progress(stage, label, percent)

    t0 = time.perf_counter()
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    stage1_dir = job_dir / "stage1"
    stage2_dir = job_dir / "stage2"
    final_dir = job_dir / "final"
    final_dir.mkdir(parents=True, exist_ok=True)

    # If client uploaded compact Ogg/Opus or FLAC and ffmpeg isn't in PATH, decode locally via libsndfile (~0.25s)
    if input_wav.suffix.lower() in (".ogg", ".opus", ".flac") and not shutil.which("ffmpeg"):
        try:
            audio_np, sr_in = sf.read(str(input_wav), dtype="float32", always_2d=True)
            decoded_wav = job_dir / "input_decoded.wav"
            sf.write(str(decoded_wav), audio_np, sr_in, subtype="PCM_16")
            del audio_np
            input_wav.unlink(missing_ok=True)
            input_wav = decoded_wav
        except Exception as exc:
            print(f"[StemForge] soundfile pre-decode warning ({exc}); passing original file.", flush=True)

    use_fast_s2 = pipeline == "cascade-fast" or pipeline == "htdemucs"
    stage2_model = FAST_STAGE2_MODEL if use_fast_s2 else STAGE2_MODEL
    is_cascade = pipeline in ("cascade", "cascade-fast")

    final_paths: Dict[str, Path] = {}

    if is_cascade:
        report(
            "stage1_separating",
            f"Stadio 1/2: estrazione Voce e Strumentale ({STAGE1_MODEL})...",
            22,
        )
        # Stage 1: Clean dedicated vocal / instrumental split
        s1_files = manager.run_separate(STAGE1_MODEL, input_wav, stage1_dir)
        s1_map: Dict[str, Path] = {}
        for p in s1_files:
            key = _classify_stem_name(p.name)
            if key:
                s1_map[key] = p

        vocals_path = s1_map.get("vocals")
        inst_path = s1_map.get("instrumental") or s1_map.get("other")
        if not vocals_path or not inst_path:
            found_names = [p.name for p in s1_files]
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Stadio 1 non ha generato Voce e Strumentale "
                    f"(modello={STAGE1_MODEL}, file trovati={found_names})."
                ),
            )

        report(
            "stage2_separating",
            f"Stadio 2/2: separazione 6 strumenti ({stage2_model})...",
            56,
        )
        # Rename Stage 1 instrumental to a clean basename so Stage 2 output names never contain "(Instrumental)"
        clean_s2_input = stage1_dir / "stage2_input.wav"
        if inst_path.resolve() != clean_s2_input.resolve():
            shutil.move(str(inst_path), str(clean_s2_input))
            inst_path = clean_s2_input

        # Stage 2: Split ONLY the vocal-free instrumental!
        s2_files = manager.run_separate(stage2_model, inst_path, stage2_dir)
        s2_map: Dict[str, Path] = {}
        for p in s2_files:
            key = _classify_stem_name(p.name)
            if key:
                s2_map[key] = p

        report("finalizing", "Ricomposizione stem e normalizzazione...", 84)
        # Keep Stage 1 pure vocals; move files atomically instead of copying 450 MB on disk
        vocals_dst = final_dir / "vocals.wav"
        shutil.move(str(vocals_path), str(vocals_dst))
        final_paths["vocals"] = vocals_dst

        for key in ("drums", "bass", "guitar", "piano", "other"):
            if key in s2_map:
                dst = final_dir / f"{key}.wav"
                shutil.move(str(s2_map[key]), str(dst))
                final_paths[key] = dst

        if len(final_paths) < 2:
            found_names = [p.name for p in s2_files]
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Stadio 2 non ha generato gli stem strumentali "
                    f"(modello={stage2_model}, file trovati={found_names})."
                ),
            )

        if "vocals" in s2_map:
            if "guitar" in final_paths:
                _reabsorb_residual(final_paths["guitar"], s2_map["vocals"], 0.72)
            if "other" in final_paths:
                _reabsorb_residual(final_paths["other"], s2_map["vocals"], 0.28)
    else:
        report(
            "stage2_separating",
            f"Separazione 6 stem passaggio singolo ({stage2_model})...",
            30,
        )
        # Single-pass 6-stem separation
        s2_files = manager.run_separate(stage2_model, input_wav, stage2_dir)
        report("finalizing", "Salvataggio stem audio...", 84)
        for p in s2_files:
            key = _classify_stem_name(p.name)
            if key in ALLOWED_STEMS:
                dst = final_dir / f"{key}.wav"
                shutil.move(str(p), str(dst))
                final_paths[key] = dst
        if not final_paths:
            found_names = [p.name for p in s2_files]
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Nessuno stem audio generato dal modello {stage2_model} "
                    f"(file trovati={found_names})."
                ),
            )

    # Fold 6 -> 4 stems cleanly into other_4s.wav while keeping guitar/piano/other
    # so upgrading 4 -> 6/8/10 stems happens in <0.5s with ZERO re-upload and ZERO re-separation!
    extra_six_stems: Dict[str, str] = {}
    stems_urls: Dict[str, str] = {}

    if mode == "4-stems" and "other" in final_paths:
        has_extra = any(k in final_paths for k in ("guitar", "piano"))
        if has_extra:
            other_audio, sr = sf.read(str(final_paths["other"]), dtype="float32", always_2d=True)
            for extra in ("guitar", "piano"):
                if extra in final_paths:
                    ex_audio, _ = sf.read(str(final_paths[extra]), dtype="float32", always_2d=True)
                    n = min(len(other_audio), len(ex_audio))
                    other_audio[:n] = np.clip(other_audio[:n] + ex_audio[:n], -1.0, 1.0)
                    del ex_audio
            other_4s_path = final_dir / "other_4s.wav"
            sf.write(str(other_4s_path), other_audio, sr, subtype="PCM_16")
            del other_audio

            for k in ("vocals", "drums", "bass"):
                if k in final_paths:
                    stems_urls[k] = f"/api/jobs/{job_id}/{k}.wav"
            stems_urls["other"] = f"/api/jobs/{job_id}/other_4s.wav"

            extra_six_stems["other"] = f"/api/jobs/{job_id}/other.wav"
            for extra in ("guitar", "piano"):
                if extra in final_paths:
                    extra_six_stems[extra] = f"/api/jobs/{job_id}/{extra}.wav"
        else:
            stems_urls = {k: f"/api/jobs/{job_id}/{k}.wav" for k in final_paths}
    else:
        stems_urls = {k: f"/api/jobs/{job_id}/{k}.wav" for k in final_paths}

    # Read actual sample rate from vocals stem
    ref_path = final_paths.get("vocals") or next(iter(final_paths.values()))
    info = sf.info(str(ref_path))

    # Remove intermediate scratch dirs to keep disk clean
    shutil.rmtree(stage1_dir, ignore_errors=True)
    shutil.rmtree(stage2_dir, ignore_errors=True)

    payload: Dict[str, object] = {
        "jobId": job_id,
        "sampleRate": info.samplerate,
        "duration": round(info.duration, 3),
        "elapsedSec": round(time.perf_counter() - t0, 2),
        "device": manager.device_info["device"],
        "gpuName": manager.device_info["gpuName"],
        "pipeline": pipeline,
        "stems": stems_urls,
    }
    if extra_six_stems:
        payload["extraSixStems"] = extra_six_stems
    return payload


def _is_dettato_installed() -> bool:
    try:
        return importlib.util.find_spec("dettato") is not None
    except Exception:
        return False


def _is_mt3_installed() -> bool:
    try:
        return importlib.util.find_spec("mt3_infer") is not None
    except Exception:
        return False


def _is_scipy_installed() -> bool:
    try:
        return importlib.util.find_spec("scipy") is not None
    except Exception:
        return False


def _available_transcription_engines() -> List[str]:
    engines: List[str] = []
    if _is_mt3_installed():
        engines.append("yourmt3")
        engines.append("mr_mt3")
    if _is_dettato_installed():
        engines.append("dettato")
    return engines


_GM_PROGRAM_LABELS: Dict[int, str] = {
    0: "Pianoforte",
    1: "Pianoforte Bright",
    2: "Piano Elettrico",
    4: "Piano Elettrico",
    5: "Piano Elettrico",
    16: "Organo",
    17: "Organo",
    18: "Organo Rock",
    19: "Organo",
    24: "Chitarra Classica",
    25: "Chitarra Acustica",
    26: "Chitarra Jazz",
    27: "Chitarra Pulita",
    28: "Chitarra Muted",
    29: "Chitarra Overdrive",
    30: "Chitarra Distorta",
    31: "Chitarra Armonici",
    32: "Contrabbasso",
    33: "Basso Elettrico",
    34: "Basso Plettro",
    35: "Basso Fretless",
    36: "Basso Slap",
    37: "Basso Slap",
    38: "Synth Bass",
    39: "Synth Bass",
    40: "Violino",
    41: "Viola",
    42: "Violoncello",
    48: "Archi",
    49: "Archi",
    52: "Voce / Coro",
    53: "Voce",
    54: "Voce Synth",
    56: "Tromba",
    65: "Sax Contralto",
    66: "Sax Tenore",
    73: "Flauto",
    80: "Synth Lead",
    81: "Synth Lead",
    88: "Synth Pad",
}


def _gm_program_label(program: int, is_drum: bool, fallback_name: str = "") -> str:
    if is_drum:
        return "Batteria"
    if program in _GM_PROGRAM_LABELS:
        return _GM_PROGRAM_LABELS[program]
    if 0 <= program <= 7:
        return "Pianoforte"
    if 16 <= program <= 23:
        return "Organo / Tastiere"
    if 24 <= program <= 31:
        return "Chitarra"
    if 32 <= program <= 39:
        return "Basso"
    if 52 <= program <= 55:
        return "Voce"
    if 80 <= program <= 95:
        return "Tastiere / Synth"
    return fallback_name.strip() or f"Strumento GM {program}"


def _parse_mido_midi_to_tracks(midi_file: object) -> List[Dict[str, object]]:
    """Converts any mido.MidiFile (from YourMT3+, MR-MT3, or Dettato) into StemForge tracks."""
    tpq = max(1, int(getattr(midi_file, "ticks_per_beat", 480) or 480))
    tracks = getattr(midi_file, "tracks", None) or []

    # 1. Build global tempo map [(abs_tick, tempo_us_per_beat)] across all tracks
    tempo_events: List[Tuple[int, int]] = [(0, 500000)]
    for tr in tracks:
        abs_tick = 0
        for msg in tr:
            abs_tick += int(getattr(msg, "time", 0) or 0)
            if getattr(msg, "type", "") == "set_tempo":
                tempo_val = int(getattr(msg, "tempo", 500000) or 500000)
                tempo_events.append((abs_tick, max(100000, tempo_val)))
    tempo_events.sort(key=lambda x: x[0])

    # Precompute cumulative seconds at each tempo breakpoint
    tempo_segments: List[Tuple[int, float, int]] = []
    cur_sec = 0.0
    prev_tick = 0
    prev_tempo = 500000
    for tick, tempo in tempo_events:
        if tick > prev_tick:
            cur_sec += ((tick - prev_tick) / tpq) * (prev_tempo / 1_000_000.0)
        if tempo_segments and tempo_segments[-1][0] == tick:
            tempo_segments[-1] = (tick, cur_sec, tempo)
        else:
            tempo_segments.append((tick, cur_sec, tempo))
        prev_tick = tick
        prev_tempo = tempo

    def ticks_to_sec(tick: int) -> float:
        # Find last segment with seg_tick <= tick
        lo, hi = 0, len(tempo_segments) - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if tempo_segments[mid][0] <= tick:
                lo = mid
            else:
                hi = mid - 1
        seg_tick, seg_sec, seg_tempo = tempo_segments[lo]
        return seg_sec + ((tick - seg_tick) / tpq) * (seg_tempo / 1_000_000.0)

    # 2. Extract notes grouped by (is_drum, program)
    grouped_notes: Dict[Tuple[bool, int], List[Dict[str, object]]] = {}
    grouped_names: Dict[Tuple[bool, int], str] = {}

    for tr in tracks:
        tr_name = str(getattr(tr, "name", "") or "").strip()
        abs_tick = 0
        channel_program: Dict[int, int] = {}
        active: Dict[Tuple[int, int], List[Tuple[float, float, int]]] = {}

        for msg in tr:
            abs_tick += int(getattr(msg, "time", 0) or 0)
            mtype = getattr(msg, "type", "")
            if mtype == "program_change":
                ch = int(getattr(msg, "channel", 0) or 0)
                channel_program[ch] = int(getattr(msg, "program", 0) or 0)
            elif mtype == "note_on" and int(getattr(msg, "velocity", 0) or 0) > 0:
                ch = int(getattr(msg, "channel", 0) or 0)
                pitch = int(getattr(msg, "note", 60) or 60)
                vel = max(0.15, min(1.0, float(getattr(msg, "velocity", 90)) / 127.0))
                prog = channel_program.get(ch, 0)
                onset_sec = ticks_to_sec(abs_tick)
                active.setdefault((ch, pitch), []).append((onset_sec, vel, prog))
            elif mtype == "note_off" or (
                mtype == "note_on" and int(getattr(msg, "velocity", 0) or 0) == 0
            ):
                ch = int(getattr(msg, "channel", 0) or 0)
                pitch = int(getattr(msg, "note", 60) or 60)
                stack = active.get((ch, pitch))
                if not stack:
                    continue
                onset_sec, vel, prog = stack.pop(0)
                end_sec = ticks_to_sec(abs_tick)
                dur = max(0.04, min(6.0, end_sec - onset_sec))
                is_drum = ch == 9
                key = (is_drum, 0 if is_drum else prog)
                if key not in grouped_names:
                    grouped_names[key] = _gm_program_label(prog, is_drum, tr_name)
                conf = max(0.48, min(0.99, 0.56 + 0.42 * vel))
                grouped_notes.setdefault(key, []).append(
                    {
                        "midi": pitch,
                        "startSec": round(max(0.0, onset_sec), 4),
                        "durationSec": round(dur, 4),
                        "velocity": round(vel, 3),
                        "confidence": round(conf, 3),
                    }
                )

        # Close any dangling notes cleanly
        end_of_track_sec = ticks_to_sec(abs_tick)
        for (ch, pitch), stack in active.items():
            is_drum = ch == 9
            for onset_sec, vel, prog in stack:
                dur = max(0.06, min(2.0, end_of_track_sec - onset_sec))
                key = (is_drum, 0 if is_drum else prog)
                if key not in grouped_names:
                    grouped_names[key] = _gm_program_label(prog, is_drum, tr_name)
                conf = max(0.48, min(0.99, 0.56 + 0.42 * vel))
                grouped_notes.setdefault(key, []).append(
                    {
                        "midi": pitch,
                        "startSec": round(max(0.0, onset_sec), 4),
                        "durationSec": round(dur, 4),
                        "velocity": round(vel, 3),
                        "confidence": round(conf, 3),
                    }
                )

    out_tracks: List[Dict[str, object]] = []
    for (is_drum, prog), notes_list in grouped_notes.items():
        if not notes_list:
            continue
        notes_list.sort(key=lambda n: (n["startSec"], n["midi"]))
        out_tracks.append(
            {
                "name": grouped_names.get((is_drum, prog), _gm_program_label(prog, is_drum)),
                "program": prog,
                "isDrum": is_drum,
                "notes": notes_list,
            }
        )

    out_tracks.sort(key=lambda t: len(t["notes"]), reverse=True)
    return out_tracks


def _load_mono_16k(audio_path: Path) -> np.ndarray:
    """Loads any WAV/FLAC/OGG file via soundfile and resamples cleanly to 16 kHz mono float32."""
    audio, sr = sf.read(str(audio_path), dtype="float32", always_2d=True)
    mono = audio.mean(axis=1).astype(np.float32)
    target_sr = 16000
    if sr == target_sr or len(mono) == 0:
        return mono
    try:
        from math import gcd
        from scipy.signal import resample_poly

        g = gcd(sr, target_sr)
        return resample_poly(mono, target_sr // g, sr // g).astype(np.float32)
    except Exception:
        n_out = max(1, int(round(len(mono) * (target_sr / float(sr)))))
        x_old = np.linspace(0.0, 1.0, len(mono), endpoint=False)
        x_new = np.linspace(0.0, 1.0, n_out, endpoint=False)
        return np.interp(x_new, x_old, mono).astype(np.float32)


class _MT3Manager:
    """Lazy-loads YourMT3+ / MR-MT3 via openmirlab/mt3-infer (MIT/Apache-2.0) on local PC."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._models: Dict[str, object] = {}
        self._device: str = "cpu"

    def _resolve_device(self) -> str:
        dev = str(manager.device_info.get("device") or "cpu")
        if dev in ("cuda", "mps"):
            return dev
        return "cpu"

    def transcribe(self, audio_path: Path, model_name: str = "yourmt3") -> Tuple[List[Dict[str, object]], str]:
        clean_name = model_name if model_name in ("yourmt3", "mr_mt3", "mt3_pytorch") else "yourmt3"
        import mt3_infer

        device = self._resolve_device()
        self._device = device
        audio_16k = _load_mono_16k(audio_path)

        with self._lock:
            midi_obj = None
            if hasattr(mt3_infer, "load_model"):
                model = self._models.get(clean_name)
                if model is None:
                    # Free previous MT3 model on CPU/low-VRAM machines before loading another
                    if self._models:
                        self._models.clear()
                        gc.collect()
                    try:
                        model = mt3_infer.load_model(clean_name, device=device)
                    except TypeError:
                        model = mt3_infer.load_model(clean_name)
                    self._models[clean_name] = model
                try:
                    midi_obj = model.transcribe(audio_16k, sr=16000)
                except TypeError:
                    midi_obj = model.transcribe(audio_16k)
            else:
                try:
                    midi_obj = mt3_infer.transcribe(audio_16k, model=clean_name, sr=16000, device=device)
                except TypeError:
                    midi_obj = mt3_infer.transcribe(audio_16k, model=clean_name, sr=16000)

        tracks = _parse_mido_midi_to_tracks(midi_obj)
        return tracks, device


class _DettatoManager:
    """Lazy-loads kobimusic/dettato (Apache-2.0) supporting both top-level dettato.transcribe and class APIs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._model: object = None
        self._device: str = "cpu"

    def _resolve_device(self) -> str:
        dev = str(manager.device_info.get("device") or "cpu")
        if dev in ("cuda", "mps"):
            return dev
        return "cpu"

    def transcribe(self, audio_path: Path, job_dir: Path) -> Tuple[List[Dict[str, object]], str]:
        import dettato

        device = self._resolve_device()
        self._device = device
        with self._lock:
            result = None
            if hasattr(dettato, "transcribe"):
                try:
                    result = dettato.transcribe(str(audio_path), device=device)
                except TypeError:
                    result = dettato.transcribe(str(audio_path))
            elif hasattr(dettato, "Dettato"):
                if self._model is None:
                    self._model = dettato.Dettato.from_pretrained(device)
                result = self._model.transcribe(str(audio_path))
            else:
                from dettato.transcriber import Transcriber

                if self._model is None:
                    self._model = Transcriber.from_pretrained(device)
                result = self._model.transcribe(str(audio_path))

        tracks = _serialize_dettato_tracks(result)
        if not tracks and hasattr(result, "save_midi"):
            try:
                import mido

                tmp_mid = job_dir / "dettato_out.mid"
                result.save_midi(str(tmp_mid))
                if tmp_mid.is_file():
                    tracks = _parse_mido_midi_to_tracks(mido.MidiFile(str(tmp_mid)))
            except Exception as exc:
                print(f"[StemForge] Dettato save_midi fallback warning: {exc}", flush=True)
        return tracks, device


mt3_manager = _MT3Manager()
dettato_manager = _DettatoManager()
_tx_jobs_lock = threading.Lock()
_tx_jobs_state: Dict[str, Dict[str, object]] = {}


def _serialize_dettato_tracks(result: object) -> List[Dict[str, object]]:
    """Normalizes Dettato transcription output tracks into StemForge JSON note tracks."""
    raw_tracks = getattr(result, "tracks", None) or []
    out_tracks: List[Dict[str, object]] = []

    for idx, tr in enumerate(raw_tracks):
        name = str(getattr(tr, "name", None) or f"Traccia {idx + 1}").strip()
        program = int(getattr(tr, "program", 0) or 0)
        is_drum = bool(getattr(tr, "is_drum", False))
        raw_notes = getattr(tr, "notes", None)
        if raw_notes is None:
            continue

        notes_out: List[Dict[str, object]] = []
        for item in raw_notes:
            try:
                if hasattr(item, "pitch") or hasattr(item, "midi"):
                    onset = float(getattr(item, "onset", getattr(item, "start", 0.0)))
                    end = float(getattr(item, "end", getattr(item, "offset", onset + 0.1)))
                    pitch = int(round(float(getattr(item, "pitch", getattr(item, "midi", 60)))))
                    vel_raw = float(getattr(item, "velocity", 0.8))
                else:
                    # Official Dettato (N, 4) array layout: [onset, end, pitch, velocity]
                    onset = float(item[0])
                    end = float(item[1])
                    pitch = int(round(float(item[2])))
                    vel_raw = float(item[3]) if len(item) > 3 else 0.8
            except Exception:
                continue

            if not (0 <= pitch <= 127):
                continue
            if onset < 0:
                onset = 0.0
            dur = max(0.04, min(6.0, end - onset))
            vel = vel_raw / 127.0 if vel_raw > 1.0 else vel_raw
            vel = max(0.15, min(1.0, vel))
            conf = max(0.45, min(0.99, 0.55 + 0.44 * vel))
            notes_out.append(
                {
                    "midi": pitch,
                    "startSec": round(onset, 4),
                    "durationSec": round(dur, 4),
                    "velocity": round(vel, 3),
                    "confidence": round(conf, 3),
                }
            )

        if notes_out:
            notes_out.sort(key=lambda n: (n["startSec"], n["midi"]))
            out_tracks.append(
                {
                    "name": _gm_program_label(program, is_drum, name),
                    "program": program,
                    "isDrum": is_drum,
                    "notes": notes_out,
                }
            )

    out_tracks.sort(key=lambda t: len(t["notes"]), reverse=True)
    return out_tracks


def _update_tx_job(job_id: str, **updates: object) -> None:
    with _tx_jobs_lock:
        entry = _tx_jobs_state.get(job_id)
        if entry is not None:
            entry.update(updates)
            entry["updatedAt"] = time.time()


def _run_transcribe_worker(
    input_path: Path, job_id: str, job_dir: Path, engine: str = "yourmt3"
) -> None:
    t0 = time.perf_counter()
    engine_label = (
        "YourMT3+ Transformer"
        if engine == "yourmt3"
        else "MR-MT3 Transformer"
        if engine == "mr_mt3"
        else "Dettato AI"
    )
    try:
        # If input is non-WAV and ffmpeg is missing, convert cleanly via soundfile
        audio_for_model = input_path
        if input_path.suffix.lower() in (".ogg", ".opus", ".flac") and not shutil.which("ffmpeg"):
            try:
                audio_np, sr_in = sf.read(str(input_path), dtype="float32", always_2d=True)
                wav_tmp = job_dir / "tx_input.wav"
                sf.write(str(wav_tmp), audio_np, sr_in, subtype="PCM_16")
                audio_for_model = wav_tmp
            except Exception:
                pass

        _update_tx_job(
            job_id,
            status="running",
            stage="loading_model",
            stageLabel=f"Caricamento {engine_label} sul PC Locale (prima volta scarica pesi AI)...",
            percent=22,
        )

        _update_tx_job(
            job_id,
            status="running",
            stage="transcribing",
            stageLabel=f"Trascrizione neurale multi-strumento con {engine_label}...",
            percent=48,
        )

        if engine in ("yourmt3", "mr_mt3"):
            tracks_payload, device = mt3_manager.transcribe(audio_for_model, model_name=engine)
        else:
            tracks_payload, device = dettato_manager.transcribe(audio_for_model, job_dir)

        _update_tx_job(
            job_id,
            status="running",
            stage="postprocess",
            stageLabel="Organizzazione tracce MIDI e rifinitura note...",
            percent=92,
        )
        elapsed = round(time.perf_counter() - t0, 2)

        _update_tx_job(
            job_id,
            status="done",
            stage="done",
            stageLabel=f"Trascrizione {engine_label} completata!",
            percent=100,
            result={
                "engine": engine,
                "device": device,
                "elapsedSec": elapsed,
                "tracks": tracks_payload,
            },
            error=None,
        )
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[StemForge] Transcribe Job {job_id} ({engine}) Exception: {exc}\n{tb}", flush=True)
        _update_tx_job(
            job_id,
            status="error",
            stage="error",
            stageLabel=f"Errore {engine_label}: {exc}",
            error=f"Errore {engine_label}: {exc}",
        )
    finally:
        shutil.rmtree(job_dir, ignore_errors=True)
        manager.end_job()


def _is_faster_whisper_installed() -> bool:
    try:
        return importlib.util.find_spec("faster_whisper") is not None
    except Exception:
        return False


class _FasterWhisperManager:
    """Lazy-loads faster-whisper (MIT, CTranslate2) for studio-grade local karaoke lyrics."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._models: Dict[str, object] = {}

    def get_model(self, model_size: str = "small"):
        clean_size = model_size if model_size in ("tiny", "base", "small", "medium") else "small"
        with self._lock:
            if clean_size in self._models:
                return self._models[clean_size]
            from faster_whisper import WhisperModel

            use_cuda = bool(manager.device_info.get("cuda"))
            device = "cuda" if use_cuda else "cpu"
            compute_type = "float16" if use_cuda else "int8"
            cache_dir = str((MODEL_DIR / "whisper_cache").resolve())
            Path(cache_dir).mkdir(parents=True, exist_ok=True)
            if not use_cuda and self._models:
                self._models.clear()
                gc.collect()
            model = WhisperModel(
                clean_size,
                device=device,
                compute_type=compute_type,
                download_root=cache_dir,
            )
            self._models[clean_size] = model
            return model


whisper_manager = _FasterWhisperManager()
_lyrics_jobs_lock = threading.Lock()
_lyrics_jobs_state: Dict[str, Dict[str, object]] = {}

_LANG_NAME_TO_CODE = {
    "italian": "it",
    "english": "en",
    "spanish": "es",
    "french": "fr",
    "german": "de",
    "portuguese": "pt",
}


def _update_lyrics_job(job_id: str, **updates: object) -> None:
    with _lyrics_jobs_lock:
        entry = _lyrics_jobs_state.get(job_id)
        if entry is not None:
            entry.update(updates)
            entry["updatedAt"] = time.time()


def _run_lyrics_worker(
    input_path: Path, job_id: str, job_dir: Path, language: str, model_size: str
) -> None:
    t0 = time.perf_counter()
    try:
        _update_lyrics_job(
            job_id,
            status="running",
            stage="loading_model",
            stageLabel=f"Caricamento Faster-Whisper ({model_size}) sul PC Locale...",
            percent=20,
        )
        model = whisper_manager.get_model(model_size)

        lang_arg = None
        clean_lang = (language or "auto").strip().lower()
        if clean_lang and clean_lang != "auto":
            lang_arg = _LANG_NAME_TO_CODE.get(clean_lang, clean_lang[:2])

        _update_lyrics_job(
            job_id,
            status="running",
            stage="transcribing",
            stageLabel="Trascrizione testo karaoke con timestamp parola per parola...",
            percent=52,
        )
        segments, info = model.transcribe(
            str(input_path),
            language=lang_arg,
            word_timestamps=True,
            vad_filter=True,
            beam_size=5,
        )

        words_out: List[Dict[str, object]] = []
        for seg in segments:
            seg_words = getattr(seg, "words", None) or []
            if seg_words:
                for w in seg_words:
                    txt = str(getattr(w, "word", "") or "").strip()
                    if not txt:
                        continue
                    s = max(0.0, float(getattr(w, "start", 0.0)))
                    e = max(s + 0.06, float(getattr(w, "end", s + 0.25)))
                    words_out.append(
                        {"text": txt, "startSec": round(s, 3), "endSec": round(e, 3)}
                    )
            else:
                seg_txt = str(getattr(seg, "text", "") or "").strip()
                if seg_txt:
                    tokens = seg_txt.split()
                    s0 = max(0.0, float(getattr(seg, "start", 0.0)))
                    e0 = max(s0 + 0.2, float(getattr(seg, "end", s0 + 1.0)))
                    step = (e0 - s0) / max(1, len(tokens))
                    for idx, tok in enumerate(tokens):
                        words_out.append(
                            {
                                "text": tok,
                                "startSec": round(s0 + idx * step, 3),
                                "endSec": round(s0 + (idx + 1) * step, 3),
                            }
                        )

        elapsed = round(time.perf_counter() - t0, 2)
        _update_lyrics_job(
            job_id,
            status="done",
            stage="done",
            stageLabel="Trascrizione testo completata!",
            percent=100,
            result={
                "engine": "faster-whisper",
                "model": model_size,
                "language": getattr(info, "language", lang_arg or "auto"),
                "elapsedSec": elapsed,
                "words": words_out,
            },
            error=None,
        )
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[StemForge] Lyrics Job {job_id} Exception: {exc}\n{tb}", flush=True)
        _update_lyrics_job(
            job_id,
            status="error",
            stage="error",
            stageLabel=f"Errore Faster-Whisper: {exc}",
            error=f"Errore Faster-Whisper: {exc}",
        )
    finally:
        shutil.rmtree(job_dir, ignore_errors=True)
        manager.end_job()


def _split_guitar_lead_rhythm_server(
    input_wav: Path, out_dir: Path
) -> Dict[str, Path]:
    """
    High-resolution 4096-pt STFT + 2D HPSS + Phase-Coherent Spatial Guitar Separator:
      - guitarLead.wav: sustained harmonic center lead / solo guitar (strips palm-muted & hard-panned L/R rhythm!)
      - guitarL.wav:    Left-panned & Left double-tracked rhythm guitar
      - guitarR.wav:    Right-panned & Right double-tracked rhythm guitar
    """
    from scipy.ndimage import median_filter
    from scipy.signal import istft, stft

    audio, sr = sf.read(str(input_wav), dtype="float32", always_2d=True)
    n_samples = audio.shape[0]
    if audio.shape[1] == 1:
        ch_l = audio[:, 0]
        ch_r = audio[:, 0].copy()
        is_stereo = False
    else:
        ch_l = audio[:, 0]
        ch_r = audio[:, 1]
        diff_rms = float(np.sqrt(np.mean((ch_l - ch_r) ** 2)))
        sum_rms = float(np.sqrt(np.mean((ch_l + ch_r) ** 2))) + 1e-8
        is_stereo = (diff_rms / sum_rms) > 0.03

    nperseg = 4096
    noverlap = 3072
    freqs, _, Zl = stft(ch_l, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
    _, _, Zr = stft(ch_r, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)

    pow_l = np.abs(Zl) ** 2
    pow_r = np.abs(Zr) ** 2
    denom = pow_l + pow_r + 1e-10
    Zm = 0.5 * (Zl + Zr)
    mag_m = np.abs(Zm)

    # 2D Harmonic / Percussive Separation (HPSS): sustained lead tones vs palm-muted rhythm chugs
    harm_mag = median_filter(mag_m, size=(1, 15))
    perc_mag = median_filter(mag_m, size=(15, 1))
    h_ratio = (harm_mag ** 2) / (harm_mag ** 2 + perc_mag ** 2 + 1e-10)

    # Lead vs Rhythm spectral priors (4096-pt = 10.7 Hz resolution)
    f = freqs[:, None]
    lead_prior = (
        0.18
        + 1.15
        * (1.0 / (1.0 + np.exp(-(f - 260.0) / 65.0)))
        * (1.0 / (1.0 + np.exp(-(5600.0 - f) / 600.0)))
        * (0.78 + 0.45 * np.exp(-(((f - 1850.0) / 1050.0) ** 2)))
    )
    rhythm_prior = (
        0.48
        + 0.72
        * (1.0 / (1.0 + np.exp(-(f - 82.0) / 18.0)))
        * (1.0 / (1.0 + np.exp(-(4600.0 - f) / 650.0)))
    )

    if is_stereo:
        dot = np.real(Zl * np.conj(Zr))
        coh = np.clip((2.0 * dot) / denom, 0.0, 1.0)
        bal = np.clip((2.0 * np.sqrt(pow_l * pow_r)) / denom, 0.0, 1.0)
        signed_pan = (pow_l - pow_r) / denom
        left_lean = np.clip(signed_pan, 0.0, 1.0)
        right_lean = np.clip(-signed_pan, 0.0, 1.0)

        # Phase-coherent Center extraction removes uncorrelated double-tracked L/R rhythm guitars!
        c_gain = np.clip(np.minimum(coh, np.minimum(np.abs(Zl), np.abs(Zr)) / (mag_m + 1e-10)), 0.0, 1.0)
        Zc = Zm * c_gain
        Zres_l = Zl - Zc
        Zres_r = Zr - Zc

        # Center bins -> Lead dominates on harmonic upper-mid ridges; off-center/percussive goes to L/R
        s_lead = ((0.22 + 1.35 * (coh * bal)) * (0.45 + 0.95 * h_ratio) * lead_prior) ** 2
        s_c_l = ((0.08 + 1.25 * left_lean) * (0.55 + 0.65 * (1.0 - h_ratio)) * rhythm_prior) ** 2
        s_c_r = ((0.08 + 1.25 * right_lean) * (0.55 + 0.65 * (1.0 - h_ratio)) * rhythm_prior) ** 2
        c_norm = s_lead + s_c_l + s_c_r + 1e-12

        m_lead_c = s_lead / c_norm
        m_l_c = s_c_l / c_norm
        m_r_c = s_c_r / c_norm

        # Residual side bins -> mostly Rhythm L / Rhythm R (with tiny high-harmonic stereo delay preserved in Lead)
        mag_rl = np.abs(Zres_l)
        mag_rr = np.abs(Zres_r)
        r_sum = mag_rl + mag_rr + 1e-10
        left_dom = np.clip((mag_rl - mag_rr) / r_sum, 0.0, 1.0)
        right_dom = np.clip((mag_rr - mag_rl) / r_sum, 0.0, 1.0)

        w_rl = ((0.85 + 1.3 * left_dom) * rhythm_prior) ** 2
        w_lead_l = (0.16 * np.clip(1.0 - left_dom * 2.4, 0.0, 1.0) * h_ratio * lead_prior) ** 2
        m_ll = w_rl / (w_rl + w_lead_l + 1e-12)
        m_lead_l = w_lead_l / (w_rl + w_lead_l + 1e-12)

        w_rr = ((0.85 + 1.3 * right_dom) * rhythm_prior) ** 2
        w_lead_r = (0.16 * np.clip(1.0 - right_dom * 2.4, 0.0, 1.0) * h_ratio * lead_prior) ** 2
        m_rr = w_rr / (w_rr + w_lead_r + 1e-12)
        m_lead_r = w_lead_r / (w_rr + w_lead_r + 1e-12)

        Z_lead_l = Zc * m_lead_c + Zres_l * m_lead_l
        Z_lead_r = Zc * m_lead_c + Zres_r * m_lead_r
        Z_gtr_l_l = Zc * m_l_c + Zres_l * m_ll
        Z_gtr_l_r = Zc * m_l_c
        Z_gtr_r_l = Zc * m_r_c
        Z_gtr_r_r = Zc * m_r_c + Zres_r * m_rr
    else:
        # Mono guitar stem: separate sustained harmonic lead ridges from rhythmic percussive chugs
        s_lead = (h_ratio * lead_prior) ** 2
        s_rhy = ((1.0 - 0.55 * h_ratio) * rhythm_prior) ** 2
        norm = s_lead + s_rhy + 1e-12
        m_lead = s_lead / norm
        m_rhy = s_rhy / norm
        Z_lead_l = Zl * m_lead
        Z_lead_r = Z_lead_l
        Z_gtr_l_l = Zl * m_rhy * 0.5
        Z_gtr_l_r = Z_gtr_l_l
        Z_gtr_r_l = Zl * m_rhy * 0.5
        Z_gtr_r_r = Z_gtr_r_l

    def _inv_stereo(Za: np.ndarray, Zb: np.ndarray) -> np.ndarray:
        _, a = istft(Za, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        _, b = istft(Zb, fs=sr, window="hann", nperseg=nperseg, noverlap=noverlap)
        a = a[:n_samples]
        b = b[:n_samples]
        if len(a) < n_samples:
            a = np.pad(a, (0, n_samples - len(a)))
            b = np.pad(b, (0, n_samples - len(b)))
        return np.clip(np.stack([a, b], axis=-1), -1.0, 1.0).astype(np.float32)

    out_dir.mkdir(parents=True, exist_ok=True)
    lead_path = out_dir / "guitarLead.wav"
    l_path = out_dir / "guitarL.wav"
    r_path = out_dir / "guitarR.wav"

    sf.write(str(lead_path), _inv_stereo(Z_lead_l, Z_lead_r), sr, subtype="PCM_16")
    sf.write(str(l_path), _inv_stereo(Z_gtr_l_l, Z_gtr_l_r), sr, subtype="PCM_16")
    sf.write(str(r_path), _inv_stereo(Z_gtr_r_l, Z_gtr_r_r), sr, subtype="PCM_16")

    return {"guitarLead": lead_path, "guitarL": l_path, "guitarR": r_path}


@app.get("/health")
def health() -> Dict[str, object]:
    manager.touch()
    mt3_ready = _is_mt3_installed()
    dettato_ready = _is_dettato_installed()
    whisper_ready = _is_faster_whisper_installed()
    scipy_ready = _is_scipy_installed()
    tx_engines = _available_transcription_engines()
    primary_tx = tx_engines[0] if tx_engines else None
    return {
        "status": "ok",
        "device": manager.device_info["device"],
        "cuda": manager.device_info["cuda"],
        "directml": bool(manager.device_info.get("directml", False)),
        "onnxProvider": manager.device_info.get("onnxProvider"),
        "gpuName": manager.device_info["gpuName"],
        "loadedModels": manager.loaded_models,
        "preloading": manager.preloading,
        "activeJobs": manager.active_jobs,
        "localMode": IDLE_SHUTDOWN_SEC > 0,
        "idleShutdownSec": IDLE_SHUTDOWN_SEC,
        "stage1Model": STAGE1_MODEL,
        "stage2Model": STAGE2_MODEL,
        "fastStage2Model": FAST_STAGE2_MODEL,
        "transcriptionReady": bool(tx_engines),
        "transcriptionEngine": primary_tx,
        "transcriptionEngines": tx_engines,
        "yourmt3Ready": mt3_ready,
        "dettatoReady": dettato_ready,
        "lyricsReady": whisper_ready,
        "lyricsEngine": "faster-whisper" if whisper_ready else None,
        "guitarSplitReady": scipy_ready,
    }


@app.post("/heartbeat")
def heartbeat() -> Dict[str, object]:
    manager.touch()
    remaining = (
        max(0, int(IDLE_SHUTDOWN_SEC - manager.idle_seconds()))
        if IDLE_SHUTDOWN_SEC > 0
        else None
    )
    return {
        "ok": True,
        "activeJobs": manager.active_jobs,
        "preloading": manager.preloading,
        "idleShutdownSec": IDLE_SHUTDOWN_SEC,
        "idleSecRemaining": remaining,
    }


@app.post("/api/shutdown", dependencies=[Depends(_verify_api_key)])
def shutdown_local(request: Request) -> Dict[str, object]:
    if IDLE_SHUTDOWN_SEC <= 0:
        raise HTTPException(
            status_code=403,
            detail="Spegnimento remoto disabilitato sui server sempre attivi.",
        )
    client_host = request.client.host if request.client else ""
    if client_host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(
            status_code=403,
            detail="Lo spegnimento locale è consentito solo da questo computer.",
        )
    _trigger_graceful_shutdown()
    return {"ok": True, "message": "Spegnimento del server locale in corso."}


def _update_job_state(job_id: str, **updates: object) -> None:
    with _jobs_lock:
        entry = _jobs_state.get(job_id)
        if entry is not None:
            entry.update(updates)
            entry["updatedAt"] = time.time()


def _run_async_job_worker(
    input_path: Path, job_id: str, job_dir: Path, pipeline: str, mode: str
) -> None:
    def on_progress(stage: str, label: str, percent: int) -> None:
        _update_job_state(
            job_id,
            status="running",
            stage=stage,
            stageLabel=label,
            percent=percent,
        )

    try:
        _update_job_state(
            job_id,
            status="running",
            stage="starting",
            stageLabel="Preparazione modelli AI sul server...",
            percent=18,
        )
        result = _process_job(
            input_path,
            job_id,
            pipeline,
            mode,
            on_progress=on_progress,
            already_counted=True,
        )
        input_path.unlink(missing_ok=True)
        _update_job_state(
            job_id,
            status="done",
            stage="done",
            stageLabel="Separazione completata!",
            percent=100,
            result=result,
            error=None,
        )
    except HTTPException as exc:
        print(f"[StemForge] Job {job_id} HTTPException: {exc.detail}", flush=True)
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job_state(
            job_id,
            status="error",
            stage="error",
            stageLabel=str(exc.detail),
            error=str(exc.detail),
            errorTrace=traceback.format_exc(),
        )
    except Exception as exc:
        tb = traceback.format_exc()
        print(f"[StemForge] Job {job_id} Exception: {exc}\n{tb}", flush=True)
        shutil.rmtree(job_dir, ignore_errors=True)
        _update_job_state(
            job_id,
            status="error",
            stage="error",
            stageLabel=f"Errore separazione server: {exc}",
            error=f"Errore separazione server: {exc}",
            errorTrace=tb,
        )


def _purge_finished_jobs_except(keep_job_id: str) -> None:
    """Deletes previous finished job folders when a new song starts so disk never accumulates."""
    with _jobs_lock:
        active_ids = {keep_job_id} if keep_job_id else set()
        active_ids.update(
            jid
            for jid, info in _jobs_state.items()
            if info.get("status") in ("queued", "running")
        )
        old_ids = [jid for jid in list(_jobs_state.keys()) if jid not in active_ids]
        for jid in old_ids:
            _jobs_state.pop(jid, None)

    for entry in JOBS_DIR.iterdir():
        try:
            if entry.name == "_preload" or entry.name in active_ids:
                continue
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
        except Exception:
            pass


def _enqueue_job(
    input_path: Path, job_id: str, job_dir: Path, pipeline: str, mode: str
) -> Dict[str, object]:
    now = time.time()
    with _jobs_lock:
        _jobs_state[job_id] = {
            "jobId": job_id,
            "status": "queued",
            "stage": "queued",
            "stageLabel": "File ricevuto: avvio separazione sul PC Locale...",
            "percent": 16,
            "startedAt": now,
            "updatedAt": now,
            "device": manager.device_info["device"],
            "gpuName": manager.device_info["gpuName"],
            "pipeline": pipeline,
            "result": None,
            "error": None,
        }
    _purge_finished_jobs_except(job_id)

    # Count job immediately so idle watchdog can never fire before thread starts
    manager.begin_job()
    threading.Thread(
        target=_run_async_job_worker,
        args=(input_path, job_id, job_dir, pipeline, mode),
        daemon=True,
    ).start()

    return {
        "jobId": job_id,
        "status": "queued",
        "device": manager.device_info["device"],
        "gpuName": manager.device_info["gpuName"],
    }


@app.post("/api/jobs/raw", dependencies=[Depends(_verify_api_key)])
async def create_separation_job_raw(
    request: Request,
    mode: str = "6-stems",
    pipeline: str = "cascade",
    ext: str = ".wav",
):
    """Ultra-fast binary streaming job upload: bypasses python-multipart & temp spooling."""
    _cleanup_old_jobs()
    if mode not in ("4-stems", "6-stems"):
        mode = "6-stems"
    if pipeline not in ("cascade", "cascade-fast", "roformer", "htdemucs"):
        pipeline = "cascade"

    safe_ext = ext.lower().strip()
    if not safe_ext.startswith("."):
        safe_ext = f".{safe_ext}"
    if safe_ext not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm", ".opus", ".aac"}:
        safe_ext = ".wav"

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    input_path = job_dir / f"input{safe_ext}"

    total_bytes = 0
    try:
        with input_path.open("wb", buffering=1024 * 1024) as out_f:
            async for chunk in request.stream():
                if chunk:
                    out_f.write(chunk)
                    total_bytes += len(chunk)
        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="File audio vuoto.")
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore ricezione flusso audio: {exc}")

    return _enqueue_job(input_path, job_id, job_dir, pipeline, mode)


@app.post("/api/jobs", dependencies=[Depends(_verify_api_key)])
async def create_separation_job(
    file: UploadFile = File(...),
    mode: str = Form(default="6-stems"),
    pipeline: str = Form(default="cascade"),
):
    """Non-blocking async job submission: returns jobId immediately so long CPU jobs never hit HTTP timeouts."""
    _cleanup_old_jobs()
    if mode not in ("4-stems", "6-stems"):
        mode = "6-stems"
    if pipeline not in ("cascade", "cascade-fast", "roformer", "htdemucs"):
        pipeline = "cascade"

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    safe_ext = Path(file.filename or "audio.wav").suffix.lower()
    if safe_ext not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm", ".opus", ".aac"}:
        safe_ext = ".wav"
    input_path = job_dir / f"input{safe_ext}"

    try:
        with input_path.open("wb", buffering=1024 * 1024) as out_f:
            while chunk := await file.read(1024 * 1024):
                out_f.write(chunk)
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore salvataggio file audio: {exc}")

    return _enqueue_job(input_path, job_id, job_dir, pipeline, mode)


@app.get("/api/jobs/{job_id}", dependencies=[Depends(_verify_api_key)])
def get_separation_job(job_id: str) -> Dict[str, object]:
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="ID job non valido.")
    manager.touch()
    with _jobs_lock:
        info = _jobs_state.get(job_id)
        if info is None:
            raise HTTPException(status_code=404, detail="Job non trovato o scaduto.")
        snap = dict(info)

    started_at = float(snap.get("startedAt", time.time()))
    elapsed = (
        float(snap["result"]["elapsedSec"])
        if isinstance(snap.get("result"), dict) and "elapsedSec" in snap["result"]
        else round(max(0.0, time.time() - started_at), 1)
    )
    snap["elapsedSec"] = elapsed
    return snap


@app.delete("/api/jobs/{job_id}", dependencies=[Depends(_verify_api_key)])
def delete_separation_job(job_id: str) -> Dict[str, object]:
    """Immediately deletes temporary WAV files for a finished job once downloaded by the browser."""
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="ID job non valido.")
    with _jobs_lock:
        info = _jobs_state.get(job_id)
        if info and info.get("status") in ("queued", "running"):
            return {"ok": False, "reason": "running"}
        _jobs_state.pop(job_id, None)
    job_dir = (JOBS_DIR / job_id).resolve()
    if job_dir.is_dir() and JOBS_DIR in job_dir.parents:
        shutil.rmtree(job_dir, ignore_errors=True)
    return {"ok": True}


@app.post("/api/separate", dependencies=[Depends(_verify_api_key)])
async def separate_upload(
    file: UploadFile = File(...),
    mode: str = Form(default="6-stems"),
    pipeline: str = Form(default="cascade"),
):
    _cleanup_old_jobs()
    if mode not in ("4-stems", "6-stems"):
        mode = "6-stems"
    if pipeline not in ("cascade", "cascade-fast", "roformer", "htdemucs"):
        pipeline = "cascade"

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    safe_ext = Path(file.filename or "audio.wav").suffix.lower()
    if safe_ext not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm"}:
        safe_ext = ".wav"
    input_path = job_dir / f"input{safe_ext}"

    try:
        with input_path.open("wb") as out_f:
            while chunk := await file.read(1024 * 1024):
                out_f.write(chunk)
        # Run CPU/GPU work in a worker thread so /health and /heartbeat stay responsive!
        result = await asyncio.to_thread(_process_job, input_path, job_id, pipeline, mode)
        input_path.unlink(missing_ok=True)
        return result
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore separazione server: {exc}")


@app.post("/api/youtube-audio", dependencies=[Depends(_verify_api_key)])
def download_youtube_audio(url: str = Form(...)):
    """Downloads original stereo audio via yt-dlp in seconds and returns it to the browser."""
    _cleanup_old_jobs()
    manager.touch()
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or parsed.netloc.lower() not in ALLOWED_YT_HOSTS:
        raise HTTPException(status_code=400, detail="URL YouTube non valido.")

    import subprocess

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / f"yt_{job_id}"
    job_dir.mkdir(parents=True, exist_ok=True)
    out_tpl = str(job_dir / "audio.%(ext)s")

    manager.begin_job()
    try:
        # Download compact native M4A/WebM stereo audio (~6 MB instead of 80 MB WAV!)
        # Browser decodes M4A/Opus natively in ms and re-uploads the compact file in <0.1s.
        subprocess.run(
            [
                "yt-dlp",
                "--no-playlist",
                "-f",
                "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
                "-o",
                out_tpl,
                url.strip(),
            ],
            check=True,
            timeout=180,
            capture_output=True,
            text=True,
        )
        candidates = [p for p in job_dir.iterdir() if p.is_file()]
        if not candidates:
            raise HTTPException(status_code=500, detail="Download audio YouTube fallito.")
        audio_path = candidates[0]
        ext = audio_path.suffix.lower() or ".m4a"
        mime_map = {
            ".m4a": "audio/mp4",
            ".webm": "audio/webm",
            ".opus": "audio/ogg",
            ".ogg": "audio/ogg",
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
        }
        return FastFileResponse(
            path=str(audio_path),
            media_type=mime_map.get(ext, "application/octet-stream"),
            filename=audio_path.name,
            headers={"X-Audio-Ext": ext},
            background=BackgroundTask(shutil.rmtree, job_dir, True),
        )
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore download YouTube locale: {exc}")
    finally:
        manager.end_job()


@app.post("/api/youtube", dependencies=[Depends(_verify_api_key)])
async def separate_youtube(
    url: str = Form(...),
    mode: str = Form(default="6-stems"),
    pipeline: str = Form(default="cascade"),
):
    """Downloads original stereo audio via yt-dlp and separates it in one server call."""
    _cleanup_old_jobs()
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https") or parsed.netloc.lower() not in ALLOWED_YT_HOSTS:
        raise HTTPException(status_code=400, detail="URL YouTube non valido.")

    import subprocess

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    out_tpl = str(job_dir / "yt.%(ext)s")

    try:
        await asyncio.to_thread(
            subprocess.run,
            [
                "yt-dlp",
                "--no-playlist",
                "-x",
                "--audio-format",
                "wav",
                "--audio-quality",
                "0",
                "-o",
                out_tpl,
                url.strip(),
            ],
            check=True,
            timeout=180,
            capture_output=True,
            text=True,
        )
        input_wav = job_dir / "yt.wav"
        if not input_wav.exists():
            raise HTTPException(status_code=500, detail="Download audio YouTube fallito.")
        result = await asyncio.to_thread(_process_job, input_wav, job_id, pipeline, mode)
        input_wav.unlink(missing_ok=True)
        return result
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore YouTube server: {exc}")


@app.get("/api/jobs/{job_id}/{stem}.wav")
def download_stem(job_id: str, stem: str):
    manager.touch()
    if not JOB_ID_RE.match(job_id) or stem not in DOWNLOADABLE_STEMS:
        raise HTTPException(status_code=400, detail="Parametri non validi.")
    wav_path = (JOBS_DIR / job_id / "final" / f"{stem}.wav").resolve()
    if not wav_path.is_file() or JOBS_DIR not in wav_path.parents:
        raise HTTPException(status_code=404, detail="Stem non trovato o scaduto.")
    return FastFileResponse(
        path=str(wav_path),
        media_type="audio/wav",
        filename=f"{stem}.wav",
    )


@app.post("/api/transcribe/jobs/raw", dependencies=[Depends(_verify_api_key)])
async def create_transcribe_job_raw(
    request: Request,
    ext: str = ".wav",
    engine: str = "auto",
):
    """Non-blocking binary upload for YourMT3+ / MR-MT3 / Dettato AI neural transcription on local PC."""
    manager.touch()
    available = _available_transcription_engines()
    if not available:
        raise HTTPException(
            status_code=501,
            detail="Nessun motore AI di trascrizione installato sul PC Locale (YourMT3+ / Dettato). Clicca 'Aggiorna PC Locale (AI Pro)' in StemForge.",
        )

    req_engine = (engine or "auto").strip().lower()
    if req_engine == "auto" or req_engine not in available:
        resolved_engine = available[0]
    else:
        resolved_engine = req_engine

    safe_ext = ext.lower().strip()
    if not safe_ext.startswith("."):
        safe_ext = f".{safe_ext}"
    if safe_ext not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm", ".opus"}:
        safe_ext = ".wav"

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / f"tx_{job_id}"
    job_dir.mkdir(parents=True, exist_ok=True)
    input_path = job_dir / f"input{safe_ext}"

    total_bytes = 0
    try:
        with input_path.open("wb", buffering=1024 * 1024) as out_f:
            async for chunk in request.stream():
                if chunk:
                    out_f.write(chunk)
                    total_bytes += len(chunk)
        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="File audio vuoto.")
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore ricezione audio trascrizione: {exc}")

    now = time.time()
    engine_name = (
        "YourMT3+"
        if resolved_engine == "yourmt3"
        else "MR-MT3"
        if resolved_engine == "mr_mt3"
        else "Dettato AI"
    )
    with _tx_jobs_lock:
        if len(_tx_jobs_state) > 20:
            for old_id in list(_tx_jobs_state.keys())[:-10]:
                if _tx_jobs_state[old_id].get("status") not in ("queued", "running"):
                    _tx_jobs_state.pop(old_id, None)
        _tx_jobs_state[job_id] = {
            "jobId": job_id,
            "status": "queued",
            "stage": "queued",
            "stageLabel": f"Audio ricevuto: avvio {engine_name} sul PC Locale...",
            "percent": 10,
            "startedAt": now,
            "updatedAt": now,
            "engine": resolved_engine,
            "device": manager.device_info["device"],
            "result": None,
            "error": None,
        }

    manager.begin_job()
    threading.Thread(
        target=_run_transcribe_worker,
        args=(input_path, job_id, job_dir, resolved_engine),
        daemon=True,
    ).start()

    return {
        "jobId": job_id,
        "status": "queued",
        "engine": resolved_engine,
        "device": manager.device_info["device"],
    }


@app.get("/api/transcribe/jobs/{job_id}", dependencies=[Depends(_verify_api_key)])
def get_transcribe_job(job_id: str) -> Dict[str, object]:
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="ID job trascrizione non valido.")
    manager.touch()
    with _tx_jobs_lock:
        info = _tx_jobs_state.get(job_id)
        if info is None:
            raise HTTPException(status_code=404, detail="Job trascrizione non trovato o scaduto.")
        snap = dict(info)

    started_at = float(snap.get("startedAt", time.time()))
    elapsed = (
        float(snap["result"]["elapsedSec"])
        if isinstance(snap.get("result"), dict) and "elapsedSec" in snap["result"]
        else round(max(0.0, time.time() - started_at), 1)
    )
    snap["elapsedSec"] = elapsed
    return snap


@app.post("/api/split-guitar/raw", dependencies=[Depends(_verify_api_key)])
async def split_guitar_raw(request: Request, ext: str = ".wav") -> Dict[str, object]:
    """High-resolution 4096-pt HPSS + Spatial Lead/Rhythm L/R guitar separator on local PC."""
    manager.touch()
    t0 = time.perf_counter()
    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / job_id
    final_dir = job_dir / "final"
    final_dir.mkdir(parents=True, exist_ok=True)
    input_path = job_dir / "guitar_input.wav"

    total_bytes = 0
    manager.begin_job()
    try:
        with input_path.open("wb", buffering=1024 * 1024) as out_f:
            async for chunk in request.stream():
                if chunk:
                    out_f.write(chunk)
                    total_bytes += len(chunk)
        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="File audio chitarra vuoto.")

        await asyncio.to_thread(_split_guitar_lead_rhythm_server, input_path, final_dir)
        input_path.unlink(missing_ok=True)
        elapsed = round(time.perf_counter() - t0, 2)
        return {
            "jobId": job_id,
            "elapsedSec": elapsed,
            "stems": {
                "guitarLead": f"/api/jobs/{job_id}/guitarLead.wav",
                "guitarL": f"/api/jobs/{job_id}/guitarL.wav",
                "guitarR": f"/api/jobs/{job_id}/guitarR.wav",
            },
        }
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore separazione chitarra Lead/Ritmica: {exc}")
    finally:
        manager.end_job()


@app.post("/api/lyrics/jobs/raw", dependencies=[Depends(_verify_api_key)])
async def create_lyrics_job_raw(
    request: Request,
    ext: str = ".wav",
    language: str = "auto",
    model: str = "small",
):
    """Non-blocking binary upload for Faster-Whisper local karaoke lyrics with word timestamps."""
    manager.touch()
    if not _is_faster_whisper_installed():
        raise HTTPException(
            status_code=501,
            detail="Faster-Whisper non ancora installato sul PC Locale. Clicca 'Aggiorna PC Locale' in StemForge.",
        )

    safe_ext = ext.lower().strip()
    if not safe_ext.startswith("."):
        safe_ext = f".{safe_ext}"
    if safe_ext not in {".wav", ".mp3", ".flac", ".m4a", ".ogg", ".webm", ".opus"}:
        safe_ext = ".wav"

    safe_model = model if model in ("tiny", "base", "small", "medium") else "small"

    job_id = uuid.uuid4().hex
    job_dir = JOBS_DIR / f"lyr_{job_id}"
    job_dir.mkdir(parents=True, exist_ok=True)
    input_path = job_dir / f"input{safe_ext}"

    total_bytes = 0
    try:
        with input_path.open("wb", buffering=1024 * 1024) as out_f:
            async for chunk in request.stream():
                if chunk:
                    out_f.write(chunk)
                    total_bytes += len(chunk)
        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="File audio voce vuoto.")
    except HTTPException:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Errore ricezione audio testo: {exc}")

    now = time.time()
    with _lyrics_jobs_lock:
        if len(_lyrics_jobs_state) > 20:
            for old_id in list(_lyrics_jobs_state.keys())[:-10]:
                if _lyrics_jobs_state[old_id].get("status") not in ("queued", "running"):
                    _lyrics_jobs_state.pop(old_id, None)
        _lyrics_jobs_state[job_id] = {
            "jobId": job_id,
            "status": "queued",
            "stage": "queued",
            "stageLabel": f"Avvio Faster-Whisper ({safe_model}) sul PC Locale...",
            "percent": 10,
            "startedAt": now,
            "updatedAt": now,
            "engine": "faster-whisper",
            "result": None,
            "error": None,
        }

    manager.begin_job()
    threading.Thread(
        target=_run_lyrics_worker,
        args=(input_path, job_id, job_dir, language, safe_model),
        daemon=True,
    ).start()

    return {"jobId": job_id, "status": "queued", "engine": "faster-whisper"}


@app.get("/api/lyrics/jobs/{job_id}", dependencies=[Depends(_verify_api_key)])
def get_lyrics_job(job_id: str) -> Dict[str, object]:
    if not JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=400, detail="ID job testo non valido.")
    manager.touch()
    with _lyrics_jobs_lock:
        info = _lyrics_jobs_state.get(job_id)
        if info is None:
            raise HTTPException(status_code=404, detail="Job testo non trovato o scaduto.")
        snap = dict(info)

    started_at = float(snap.get("startedAt", time.time()))
    elapsed = (
        float(snap["result"]["elapsedSec"])
        if isinstance(snap.get("result"), dict) and "elapsedSec" in snap["result"]
        else round(max(0.0, time.time() - started_at), 1)
    )
    snap["elapsedSec"] = elapsed
    return snap


def _is_port_in_use(host: str, port: int) -> bool:
    probe_host = "127.0.0.1" if host in ("0.0.0.0", "") else host
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex((probe_host, port)) == 0


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("HOST", "127.0.0.1" if IDLE_SHUTDOWN_SEC > 0 else "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    if _is_port_in_use(host, port):
        print(f"[StemForge] Server già attivo su http://{host}:{port}.", flush=True)
    else:
        pid_file = Path.cwd() / "server.pid"
        try:
            pid_file.write_text(str(os.getpid()), encoding="utf-8")
        except Exception:
            pass
        try:
            uvicorn.run(app, host=host, port=port, log_level="info")
        finally:
            try:
                pid_file.unlink(missing_ok=True)
            except Exception:
                pass
