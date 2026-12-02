# ttsu OCR image for scans of text books (manga part E): NDLOCR-Lite (National Diet Library,
# CC BY 4.0; its layout model also under the DINOv3 License), CPU (onnxruntime), built on the PC.
#
# Pinned: the release tag 2.0.0, checked against its commit; the project's own requirements.txt
# pins every package (the GUI's flet is left out: the command line never loads it). The ONNX
# models (v2) are not in the image: the program downloads them once into the mounted cache
# (XDG_CACHE_HOME/ndlocr-lite/models/v2) and checks each file's SHA-256 itself (model_download.py).
FROM python:3.11-slim-bookworm

ARG NDLOCR_REPO=https://github.com/ndl-lab/ndlocr-lite.git
ARG NDLOCR_TAG=2.0.0
ARG NDLOCR_COMMIT_PREFIX=1f3adc7

RUN apt-get update \
  && apt-get install -y --no-install-recommends git libglib2.0-0 libgl1 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/ndlocr
RUN git clone --branch "$NDLOCR_TAG" --depth 1 "$NDLOCR_REPO" . \
  && git rev-parse HEAD > /opt/ndlocr/COMMIT \
  && case "$(cat /opt/ndlocr/COMMIT)" in "$NDLOCR_COMMIT_PREFIX"*) ;; *) echo "unexpected commit" >&2; exit 1;; esac \
  && rm -rf .git

RUN grep -v -i '^flet' requirements.txt > /tmp/req.txt \
  && pip install --no-cache-dir -r /tmp/req.txt \
  && pip install --no-cache-dir --no-deps . \
  && pip freeze > /opt/ndlocr/freeze.txt

COPY pages.py book.py /opt/ttsu/

ENV PYTHONUNBUFFERED=1 \
  XDG_CACHE_HOME=/models/cache

LABEL org.opencontainers.image.title="ttsu-ocr-ndlocr" \
  ttsu.ndlocr-lite="2.0.0"

ENTRYPOINT ["ndlocr-lite"]
