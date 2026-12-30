"""
One-command Serverless GPU deploy on Modal.com (L4 GPU, scales to zero when idle!).
Deploy:
    pip install modal
    modal setup
    modal deploy backend/modal_app.py

Copy the printed HTTPS URL and paste it inside StemForge -> "Server AI (GPU)".
Models are cached permanently in a Modal Volume AND kept hot in GPU memory
for 5 minutes after each request (scaledown_window=300).
"""

import modal

app = modal.App("stemforge-ai-gpu")
model_volume = modal.Volume.from_name("stemforge-models-cache", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("ffmpeg", "libsndfile1")
    .pip_install(
        "fastapi>=0.115.0",
        "uvicorn>=0.32.0",
        "python-multipart>=0.0.12",
        "audio-separator[gpu]>=0.30.0",
        "soundfile>=0.12.1",
        "numpy>=1.26.0",
        "yt-dlp>=2025.1.0",
    )
    .add_local_file("backend/app.py", remote_path="/root/app.py")
)


@app.function(
    image=image,
    gpu="L4",
    memory=16384,
    timeout=600,
    scaledown_window=300,
    volumes={"/models": model_volume},
    env={
        "MODEL_DIR": "/models",
        "JOBS_DIR": "/tmp/stemforge_jobs",
        "PRELOAD_MODELS": "1",
        "STAGE1_MODEL": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
        "STAGE2_MODEL": "BS-Roformer-SW.ckpt",
        "FAST_STAGE2_MODEL": "htdemucs_6s.yaml",
    },
)
@modal.asgi_app()
def web_app():
    import sys

    if "/root" not in sys.path:
        sys.path.insert(0, "/root")
    from app import app as fastapi_app

    return fastapi_app
