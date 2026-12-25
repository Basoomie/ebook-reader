"""ttsu voices runner: the voices of languages other than Japanese, run inside the
ttsu-voices image (audio.cpp). It takes the same commands, job.json, requests and answers as
the Japanese program (../tts/ttsu_tts.py, where they are described), so the worker treats both
alike:

  ttsu_voices.py run --job /work/job.json    a job of the reader
  ttsu_voices.py serve                        the voice kept loaded (requests on stdin)
  ttsu_voices.py check                        the graphics card visible?

What differs:
- job.json and "read" requests also have "language" ("en") and "words" (what is said in the
  voice clip; each entry of "voices" has its own "words"). These models copy a voice better when
  they know its words, and were measured only that way, so a clip without them is refused.
- A sentence is read as it comes ("reading"): nothing is turned into kana.
- One sentence per model call ("batch" is not used): that is how the models were measured.
- The models are the ones in MODELS, each one 8-bit file of a pinned repository.

A model loads from a copy in the Docker volume at /fast, made the first time: audio.cpp reads its
file in small pieces, which through a Windows folder took 70 to 306 s (measured), and 2 s for the
same model from the volume. Without room for the copy it loads from the models folder.

audio.cpp's own server does the reading; it listens inside the container only (127.0.0.1) and
keeps the model loaded between requests. Python's standard library only.
"""
from __future__ import annotations

import argparse
import array
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path

SERVER = os.environ.get("TTSU_AUDIOCPP_SERVER", "/app/audiocpp_server")
HUB = os.environ.get("TTSU_HUB", "https://huggingface.co")
PORT = int(os.environ.get("TTSU_AUDIOCPP_PORT", "8971"))
OUT_RATE = 48000
FAST = Path(os.environ.get("TTSU_FAST", "/fast"))

# source -> audio.cpp's family and task, the file, whether it takes a language, and its sound
# steps per second (what "max_tokens" counts; None: the model sets the length itself).
MODELS = {
    "audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-Base-GGUF": (
        "qwen3_tts", "tts", "qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf", True, 12.5),
    "audio-cpp/audio.cpp-gguf/OmniVoice-GGUF": (
        "omnivoice", "clon", "omnivoice-q8_0.gguf", True, None),
    "audio-cpp/audio.cpp-gguf/Higgs-Audio-v3-TTS-4B-GGUF": (
        "higgs_audio_tts", "clon", "higgs-audio-v3-tts-4b-q8_0.gguf", False, 25.0),
    "audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF": (
        "qwen3_tts", "tts", "qwen3-tts-12hz-1.7b-voicedesign-q8_0.gguf", True, 12.5),
}
# Those that make a voice from a description; they can't copy a clip.
DESIGNERS = {"audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF"}


def spec_of(model: dict) -> tuple:
    """How to run a model: this program's own list, or what the server says of one the user added
    (`spec`: family, file, whether it takes a language)."""
    known = MODELS.get(model["source"])
    if known:
        return known
    spec = model.get("spec") or {}
    family, name = str(spec.get("family") or ""), str(spec.get("file") or "")
    if not re.fullmatch(r"[a-z0-9_]+", family) or not re.fullmatch(r"[\w. ()+-]+\.gguf", name):
        raise ValueError(f"This program doesn't know the model {model['source']}")
    return (family, "clon", name, spec.get("language") is True, None)

# A sentence whose sound can't be right is read again with the next seed. In 3,311 sentences read
# by these models none took longer than 3 s + letters / 8, and none was faster than 20 letters a
# second except one that was skipped. A model does go wrong this way when the clip's words are not
# what the clip says: it speaks on without end, or skips the sentence (measured 2026-12-24).
# Letters of an alphabet: a language written in syllables or words needs limits of its own.
TRIES = 3


def longest_seconds(text: str) -> float:
    return 6 + len(text) / 6


def shortest_seconds(text: str) -> float:
    letters = sum(ch.isalnum() for ch in text)
    return letters / 30 if letters >= 12 else 0.0


def log(msg: str) -> None:
    print(f"TTSU {msg}", flush=True)


def reason(exc: BaseException) -> str:
    text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
    return text[:500]


def model_dir(models_dir: str, source: str, revision: str) -> Path:
    """The model's own folder: <models>/<owner>--<name>[--<subfolder>]/<revision>."""
    return Path(models_dir) / "--".join(source.split("/")) / revision


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _expected(url: str) -> tuple[int | None, str | None]:
    """The file's size and SHA-256 as the hub states them (before its redirect to the file)."""
    req = urllib.request.Request(url, method="HEAD")
    try:
        res = urllib.request.build_opener(_NoRedirect).open(req, timeout=60)
        headers = res.headers
    except urllib.error.HTTPError as exc:
        if exc.code not in (301, 302, 303, 307, 308):
            raise
        headers = exc.headers
    size = headers.get("X-Linked-Size")
    etag = (headers.get("X-Linked-ETag") or "").strip('W/"')
    return (int(size) if size else None, etag if re.fullmatch(r"[0-9a-f]{64}", etag) else None)


def ensure_model(source: str, revision: str, name: str, models_dir: str) -> Path:
    """The model's file, downloaded on first use and checked against the hub's SHA-256."""
    folder = model_dir(models_dir, source, revision)
    target = folder / name
    if target.is_file():
        return target
    folder.mkdir(parents=True, exist_ok=True)
    parts = source.split("/")
    url = f"{HUB}/{'/'.join(parts[:2])}/resolve/{revision}/{urllib.parse.quote('/'.join(parts[2:] + [name]))}"
    size, sha = _expected(url)
    tmp = folder / f".{name}.part"
    digest = hashlib.sha256()
    done, told = 0, 0.0
    with urllib.request.urlopen(url, timeout=120) as res, open(tmp, "wb") as f:
        while chunk := res.read(4 << 20):
            f.write(chunk)
            digest.update(chunk)
            done += len(chunk)
            if time.monotonic() - told > 10:
                told = time.monotonic()
                log("stage downloading")
    if (size is not None and done != size) or (sha is not None and digest.hexdigest() != sha):
        tmp.unlink(missing_ok=True)
        raise RuntimeError("The model's download is damaged; it is downloaded again next time")
    os.replace(tmp, target)
    return target


def fast_copy(file: Path, models_dir: str) -> Path:
    """The model's copy in the volume; copies of models that left the models folder are removed."""
    if not FAST.is_dir():
        return file
    root = Path(models_dir)
    for old in FAST.glob("*/*"):
        if not (root / old.relative_to(FAST)).is_dir():
            shutil.rmtree(old, ignore_errors=True)
    copy = FAST / file.relative_to(root)
    size = file.stat().st_size
    if copy.is_file() and copy.stat().st_size == size:
        return copy
    tmp = copy.with_name(copy.name + ".part")
    try:
        if shutil.disk_usage(FAST).free < size + (2 << 30):
            return file
        copy.parent.mkdir(parents=True, exist_ok=True)
        with open(file, "rb") as src, open(tmp, "wb") as dst:
            shutil.copyfileobj(src, dst, 8 << 20)
        os.replace(tmp, copy)
        return copy
    except OSError as exc:
        print(f"no fast copy: {exc}", file=sys.stderr)
        tmp.unlink(missing_ok=True)
        return file


class Voices:
    """audio.cpp's server with one model."""

    def __init__(self) -> None:
        self.child: subprocess.Popen | None = None
        self.key: tuple[str, str] | None = None
        self.takes_language = False
        self.steps: float | None = None
        self.language = "en"
        self.designer = False

    def stop(self) -> None:
        child, self.child, self.key = self.child, None, None
        if child is None:
            return
        child.terminate()
        try:
            child.wait(20)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()

    def load(self, model: dict, models_dir: str) -> dict:
        self.stop()
        source, revision = model["source"], model["revision"]
        family, task, name, takes_language, steps = spec_of(model)
        log("stage downloading")
        t0 = time.monotonic()
        file = ensure_model(source, revision, name, models_dir)
        t1 = time.monotonic()
        log("stage loading")
        file = fast_copy(file, models_dir)
        self.takes_language, self.steps = takes_language, steps
        self.designer = source in DESIGNERS
        config = {
            "host": "127.0.0.1", "port": PORT, "backend": "cuda", "lazy_load": False,
            "max_loaded_models": 1, "ui": False,
            "models": [{"id": "voice", "family": family, "path": str(file), "task": task,
                        "mode": "offline"}],
        }
        path = Path("/tmp/ttsu-server.json")
        path.write_text(json.dumps(config), encoding="utf-8")
        # Its output goes to stderr: stdout is the worker's.
        self.child = subprocess.Popen(
            [SERVER, "--config", str(path)], stdout=sys.stderr, stderr=sys.stderr)
        told = time.monotonic()
        while True:
            if self.child.poll() is not None:
                code = self.child.returncode
                self.stop()
                raise RuntimeError(f"The voice model could not be loaded (exit code {code})")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/health", timeout=5) as r:
                    if r.status == 200:
                        break
            except (urllib.error.URLError, OSError):
                pass
            if time.monotonic() - told > 20:
                told = time.monotonic()
                log("stage loading")
            time.sleep(0.25)
        self.key = (source, revision)
        return {"description": self.designer, "clip": not self.designer, "downloadSeconds": round(t1 - t0, 2),
                "loadSeconds": round(time.monotonic() - t1, 2)}

    def say(self, text: str, clip: str | None, words: str | None, seed: int,
            caption: str | None = None) -> tuple[array.array, int]:
        """One sentence: its samples (16-bit, one channel) and their rate."""
        for n in range(TRIES):
            got = self.ask(text, clip, words, seed + n, caption)
            if got is not None:
                seconds = len(got[0]) / got[1]
                if shortest_seconds(text) <= seconds < longest_seconds(text) - 0.2:
                    return got
            print(f"length wrong, try {n + 1}: {'no end' if got is None else round(seconds, 1)} "
                  f"for {len(text)} letters", file=sys.stderr, flush=True)
        raise RuntimeError(
            "This description gave no usable voice: try again, or describe it differently"
            if caption else f"The voice could not read “{text[:60]}{'…' if len(text) > 60 else ''}” in {TRIES} "
            "tries. Check that its words (Settings > Audiobooks > Voices) are everything said in "
            "its clip")

    def ask(self, text: str, clip: str | None, words: str | None, seed: int,
            caption: str | None = None) -> tuple[array.array, int] | None:
        """One try; None: the model reached the longest length without an end."""
        body = {"model": "voice", "input": text, "seed": seed}
        if caption:
            body["instruct"] = caption
        else:
            body["voice_ref"] = {"type": "path", "path": clip}
            body["reference_text"] = words
        if self.takes_language:
            body["language"] = self.language
        if self.steps:
            body["max_tokens"] = int(longest_seconds(text) * self.steps)
        req = urllib.request.Request(
            f"http://127.0.0.1:{PORT}/v1/audio/speech", data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=300) as res:
                data = res.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", "replace")
            try:
                raw = json.loads(raw)["error"]["message"]
            except (ValueError, KeyError, TypeError):
                pass
            if "max_tokens" in str(raw):
                return None
            raise RuntimeError(f"The voice model refused a sentence: {str(raw)[:300]}") from None
        except (urllib.error.URLError, OSError):
            if self.child is None or self.child.poll() is not None:
                self.stop()
                raise RuntimeError("The voice model stopped (out of graphics memory?)") from None
            raise
        return samples_of(data)


def samples_of(data: bytes) -> tuple[array.array, int]:
    with wave.open(io.BytesIO(data)) as w:
        if w.getsampwidth() != 2:
            raise RuntimeError("The voice model's audio is not 16-bit")
        channels, rate = w.getnchannels(), w.getframerate()
        samples = array.array("h", w.readframes(w.getnframes()))
    if channels > 1:
        samples = array.array("h", (sum(samples[i:i + channels]) // channels
                                    for i in range(0, len(samples), channels)))
    if not samples:
        raise RuntimeError("The voice model gave no sound for a sentence")
    return samples, rate


def sentence_units(sentences, *, clip, words, seed: int, voices: dict | None):
    """What the model reads, in order: (sentence index, reading, clip, its words, seed)."""
    units = []
    for i, s in enumerate(sentences):
        segments = s.get("segments") or [{"reading": s["reading"], "voice": None}]
        for seg in segments:
            v = (voices or {}).get(seg.get("voice")) or {}
            own = v.get("voice")
            units.append((i, seg["reading"].strip(), own or clip,
                          v.get("words") if own else words, int(v.get("seed", seed))))
    return units


def read_sentences(model, sentences, *, clip, words, seed, pauses, last_gap_ms, voices=None,
                   on_progress=None, caption=None):
    """One chapter (or read-aloud batch): (samples, rate, cues [[startMs, endMs]] and the words
    said, one per sentence), joined with the same pauses as the Japanese program."""
    units = sentence_units(sentences, clip=clip, words=words, seed=seed, voices=voices)
    if caption and not model.designer:
        raise ValueError("This model can't make a voice from a description")
    if not caption and model.designer:
        raise ValueError("This model only makes voices from a description")
    for _, _, c, w, _ in units if not caption else ():
        if not c:
            raise ValueError("Choose a voice: this model can only copy one")
        if not (w or "").strip():
            raise ValueError("This voice has no words yet: add what is said in its clip")
    # All of one voice, then the next: a model studies the clip again at every change of voice.
    # One chapter with 4 changes, back to back: Qwen3 read 1.4 to 1.5 times faster this way
    # (measured 2026-12-24).
    order = list(dict.fromkeys(u[2] for u in units))
    sounds, done = {}, 0
    for k, (_, text, c, w, sd) in sorted(enumerate(units), key=lambda x: order.index(x[1][2])):
        if text:
            sounds[k] = model.say(text, c, w, sd, caption)
        done += 1
        if on_progress:
            on_progress(done, len(units))
    out = array.array("h")
    cues, spoken = [], []
    rate = None

    def silence(ms):
        out.extend(array.array("h", bytes(2 * int(rate * ms / 1000))))

    k = 0
    for i, s in enumerate(sentences):
        start, parts = None, []
        while k < len(units) and units[k][0] == i:
            text = units[k][1]
            if text:
                got, r = sounds.pop(k)
                if rate is None:
                    rate = r
                elif r != rate:
                    raise RuntimeError("The voice model changed its sound format")
                if start is None:
                    start = len(out)
                else:
                    silence(int(pauses.get("dialogueMs", 150)))
                out.extend(got)
                parts.append(text)
            k += 1
        r = rate or OUT_RATE
        if start is None:
            start = len(out)
        cues.append([round(start * 1000 / r), round(len(out) * 1000 / r)])
        spoken.append(" ".join(parts))
        if rate is not None:
            if i == len(sentences) - 1:
                silence(last_gap_ms)
            elif s.get("paragraphEnd"):
                silence(pauses.get("paragraphMs", 700))
            else:
                silence(pauses.get("sentenceMs", 300))
    if rate is None:
        raise ValueError("Nothing to read")
    return out, rate, cues, spoken


def write_part(out: Path, name: str, samples, rate: int, cues, spoken) -> int:
    """`<name>.flac` (48 kHz mono) and `<name>.json`, as the Japanese program writes them."""
    flac = out / f".{name}.flac.part"
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-v", "error", "-y", "-f", "s16le", "-ar", str(rate), "-ac", "1",
         "-i", "pipe:0", "-ar", str(OUT_RATE), "-c:a", "flac", "-sample_fmt", "s16", "-f", "flac",
         str(flac)],
        input=samples.tobytes(), check=True)
    os.replace(flac, out / f"{name}.flac")
    duration_ms = round(len(samples) * 1000 / rate)
    meta = out / f".{name}.json.part"
    meta.write_text(json.dumps({"durationMs": duration_ms, "cues": cues, "spoken": spoken},
                               ensure_ascii=False), encoding="utf-8")
    os.replace(meta, out / f"{name}.json")
    return duration_ms


def cmd_run(job_path: str) -> int:
    job = json.loads(Path(job_path).read_text(encoding="utf-8"))
    out = Path(job["out"])
    out.mkdir(parents=True, exist_ok=True)
    model = Voices()
    model.language = job.get("language") or "en"
    try:
        caps = model.load(job["model"], job["modelsDir"])
        log("model " + json.dumps(caps))
        log("stage generating")
        chapters = job["chapters"]
        for ci, chapter in enumerate(chapters):

            def progress(done, total, ci=ci, chapter=chapter):
                log("progress " + json.dumps(
                    {"chapter": chapter["index"], "chapterNumber": ci + 1,
                     "chapters": len(chapters), "done": done, "total": total}))

            pauses = job["pauses"]
            result = read_sentences(
                model, chapter["sentences"], clip=job.get("voice"), words=job.get("words"),
                seed=int(job.get("seed", 1234)), pauses=pauses, voices=job.get("voices"),
                last_gap_ms=pauses.get("chapterMs", 0), on_progress=progress,
                caption=job.get("caption"))
            ms = write_part(out, f"part-{int(chapter['index']):04d}", *result)
            log("chapter-done " + json.dumps({"index": chapter["index"], "durationMs": ms}))
    finally:
        model.stop()
    return 0


def cmd_serve() -> int:
    model = Voices()
    log("stage ready-for-requests")
    try:
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError:
                log("serve-error " + json.dumps({"error": "not JSON"}))
                continue
            op = req.get("op")
            if op == "quit":
                log("stage quitting")
                return 0
            if op == "load":
                key = (req["model"]["source"], req["model"]["revision"])
                if model.key == key:
                    log("loaded " + json.dumps({"already": True}))
                    continue
                try:
                    log("loaded " + json.dumps(model.load(req["model"], req["modelsDir"])))
                except Exception as exc:  # noqa: BLE001 - the worker shows the reason
                    model.stop()
                    log("load-error " + json.dumps({"error": reason(exc)}))
            elif op == "read":
                rid = req.get("id")
                try:
                    if model.key is None:
                        raise RuntimeError("No model is loaded")
                    model.language = req.get("language") or "en"
                    out = Path(req["out"])
                    out.mkdir(parents=True, exist_ok=True)
                    result = read_sentences(
                        model, req["sentences"], clip=req.get("voice"), words=req.get("words"),
                        seed=int(req.get("seed", 1234)), pauses=req.get("pauses", {}),
                        voices=req.get("voices"), last_gap_ms=int(req.get("lastGapMs", 0)),
                        caption=req.get("caption"),
                        on_progress=lambda d, t: log(
                            "progress " + json.dumps({"id": rid, "done": d, "total": t})))
                    ms = write_part(out, req["name"], *result)
                    log("read-done " + json.dumps({"id": rid, "durationMs": ms}))
                except Exception as exc:  # noqa: BLE001 - the worker shows the reason
                    log("read-error " + json.dumps({"id": rid, "error": reason(exc)}))
            else:
                log("serve-error " + json.dumps({"error": f"unknown op {op!r}"}))
    finally:
        model.stop()
    return 0


def cmd_check() -> int:
    got = subprocess.run([SERVER, "--list-devices"], capture_output=True, text=True)
    ok = "CUDA" in got.stdout + got.stderr
    print(json.dumps({"cuda": ok}))
    return 0 if ok else 1


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="ttsu_voices.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run").add_argument("--job", required=True)
    sub.add_parser("serve")
    sub.add_parser("check")
    args = ap.parse_args(argv)
    if args.cmd == "serve":
        return cmd_serve()
    if args.cmd == "run":
        try:
            return cmd_run(args.job)
        except Exception as exc:  # noqa: BLE001 - the worker shows the reason
            log(f"error {reason(exc)}")
            return 1
    return cmd_check()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
