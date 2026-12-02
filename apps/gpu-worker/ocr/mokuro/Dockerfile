# ttsu OCR image for manga (manga part E): mokuro (comic-text-detector + manga-ocr) with CUDA,
# built on the PC and run with `docker run --gpus all`.
#
# Pinned: mokuro and manga-ocr by version, torch/torchvision by version and CUDA build (the same
# torch 2.10 cu128 the TTS image runs on this RTX 4070), every other package by the constraints
# file written from the first build (constraints.txt). Model weights are not in the image: the
# manga-ocr model is a plain local folder of one Hugging Face revision, passed by path
# (--pretrained_model_name_or_path); comic-text-detector's weights sit in the mounted cache
# (XDG_CACHE_HOME/manga-ocr/comictextdetector.pt), fetched by fetch_models.py and pinned by SHA-256.
FROM python:3.11-slim-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir torch==2.10.0 torchvision==0.25.0 \
    --index-url https://download.pytorch.org/whl/cu128

COPY mokuro/constraints.txt /opt/ttsu/constraints.txt
RUN pip install --no-cache-dir -c /opt/ttsu/constraints.txt mokuro==0.2.5 manga-ocr==0.1.16 \
  && pip freeze > /opt/ttsu/freeze.txt

COPY pages.py fetch_models.py /opt/ttsu/

ENV PYTHONUNBUFFERED=1 \
  XDG_CACHE_HOME=/models/cache \
  HF_HOME=/models/hf \
  HF_HUB_DISABLE_SYMLINKS=1 \
  HF_HUB_OFFLINE=1

LABEL org.opencontainers.image.title="ttsu-ocr-mokuro" \
  ttsu.mokuro="0.2.5" ttsu.manga-ocr="0.1.16" ttsu.torch="2.10.0+cu128"

ENTRYPOINT ["mokuro"]
