"""Manga part E: fetch mokuro's models once into the shared model folder (mounted at /models).

- manga-ocr: kha-white/manga-ocr-base at one revision, as a plain folder (no cache links):
  /models/manga-ocr-base/<revision>/
- comic-text-detector: comictextdetector.pt (manga-image-translator release beta-0.2.1, the file
  mokuro itself downloads) into XDG_CACHE_HOME/manga-ocr/, checked against the SHA-256 given.

    python fetch_models.py <manga-ocr revision> <detector sha256 or "record">

"record" prints the detector's SHA-256 the first time (none is published) so it can be pinned.
"""
import hashlib
import os
import sys
import urllib.request

REPO = "kha-white/manga-ocr-base"
DETECTOR_URL = "https://github.com/zyddnys/manga-image-translator/releases/download/beta-0.2.1/comictextdetector.pt"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main(revision, detector_sha):
    os.environ.pop("HF_HUB_OFFLINE", None)
    from huggingface_hub import snapshot_download

    target = os.path.join("/models/manga-ocr-base", revision)
    if not os.path.exists(os.path.join(target, "pytorch_model.bin")):
        snapshot_download(REPO, revision=revision, local_dir=target)
    print("manga-ocr", target, sha256(os.path.join(target, "pytorch_model.bin")))

    cache = os.path.join(os.environ.get("XDG_CACHE_HOME", "/models/cache"), "manga-ocr")
    os.makedirs(cache, exist_ok=True)
    det = os.path.join(cache, "comictextdetector.pt")
    if not os.path.exists(det):
        tmp = det + ".part"
        urllib.request.urlretrieve(DETECTOR_URL, tmp)
        os.replace(tmp, det)
    got = sha256(det)
    print("detector", det, got)
    if detector_sha != "record" and got != detector_sha:
        os.remove(det)
        sys.exit("detector SHA-256 differs from the pinned one")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
