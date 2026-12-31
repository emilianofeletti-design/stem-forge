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
DOWNLOADABLE_STEMS = ALLOWED_STEMS | {"other_4s"}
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


@app.get("/health")
def health() -> Dict[str, object]:
    manager.touch()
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
