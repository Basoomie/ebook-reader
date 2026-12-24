# ttsu voices image (stage B of docs/design/audiobook-languages.md): the voices of languages
# other than Japanese, run by audio.cpp (Apache-2.0). Built on the PC by `main.js build-voices`.
# audio.cpp 0.9.9 (full, CUDA 12, espeak) pinned by digest; Python and ffmpeg are in it already.
# Models are not in the image: they download into the shared models folder on first use.
FROM ghcr.io/0xshug0/audio.cpp@sha256:72d0933aa5b02e3f691485a03c512aa4246aa74eec28fad80a104cad64b50622

COPY ttsu_voices.py /opt/ttsu/

# The fast copies of the models (a Docker volume; new ones take this folder's owner).
USER root
RUN install -d -o ubuntu -g ubuntu /fast
USER ubuntu

ENV PYTHONUNBUFFERED=1

ENTRYPOINT ["python3", "/opt/ttsu/ttsu_voices.py"]
