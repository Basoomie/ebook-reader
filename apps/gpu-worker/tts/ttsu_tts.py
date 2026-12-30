"""ttsu TTS runner (WP17), run inside the ttsu-irodori image.

  ttsu_tts.py run --job /work/job.json      a job of the reader (worker: apps/gpu-worker)
  ttsu_tts.py serve                          the voice kept loaded (read-aloud, Enrich clips;
                                             requests on stdin, see cmd_serve)
  ttsu_tts.py sample --spec /work/spec.json  the model-choice samples (step A)
  ttsu_tts.py check                          CUDA visible?

`run`: loads the job's model once (downloaded on first use into
/models/<owner>--<name>[--<subfolder>]/<revision>/, plain files), then reads the job's
chapters. Every sentence's reading (furigana already applied by the server) is turned into
kana (kana.py) and synthesized; sentences go through the model in batches, but each one
gets its own audio, so its start and end in the chapter are exact. A chapter is written as
/work/out/part-NNNN.flac (48 kHz mono) plus part-NNNN.json ({durationMs, cues, spoken}),
then "TTSU chapter-done {...}" is printed and the worker uploads it.

job.json:
  { "model": {"source": "...", "revision": "<sha>"}, "modelsDir": "/models",
    "precision": "bf16", "voice": "/work/voice.wav" | null, "caption": "..." | null,
    "seed": 1234, "pauses": {"sentenceMs": 300, "paragraphMs": 700, "chapterMs": 2000,
    "dialogueMs": 150},
    "voices": {"narration": {"voice": "/work/voice.wav", "seed": 1234},
               "dialogue": {"voice": "/work/voice-dialogue.wav", "seed": 99}},
    "whole": false, "batch": 8, "out": "/work/out",
    "chapters": [{"index": 0, "title": "...", "sentences": [{"text", "reading", "paragraphEnd",
                  "segments": [{"reading", "voice": "dialogue"}, ...]}]}] }

Season 2 Phase 12 session 4 (narration and dialogue voices): a sentence may come in runs
("segments"), each read with the voice its key names in "voices" (its clip and seed); the runs
of a sentence go through the model like sentences do (in batches, several voices in one batch:
Irodori batches requests by settings, not by reference clip) and are joined with
pauses.dialogueMs. A sentence still gets one cue, so subtitles and whispersync are unchanged.
Without "segments" the sentence is read with "voice" and "seed", as before.

Lines on stdout starting with "TTSU " are for the worker: "TTSU stage <name>",
"TTSU model {...}", "TTSU progress {...}", "TTSU chapter-done {...}", "TTSU error <text>".

`sample` (the model-choice step): loads one model once and reads a few short items,
each item as the real pipeline will read a book: sentence by sentence (one model call
per sentence, so each sentence's length is exact), joined with fixed pauses.

spec.json:
  {
    "model": "Aratako/Irodori-TTS-v4.1-Small",      # Hugging Face repo[/subfolder]
    "revision": "<commit sha>",                     # pinned model revision
    "precision": "bf16" | "fp32",
    "out": "/work/out/<name>",
    "items": [
      {"name": "...", "paragraphs": [[{"text": "...", "reading": "..."}, ...], ...],
       "kana": true, "caption": null, "ref": "/work/ref.wav" | null, "seed": 1234}
    ],
    "pauses": {"sentenceMs": 300, "paragraphMs": 700}
  }

Writes <out>/<item>.wav, <out>/<item>.json (cues, readings, timings) and <out>/stats.json.
Progress lines on stdout start with "TTSU ".
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import torch


def log(msg: str) -> None:
    print(f"TTSU {msg}", flush=True)


def model_dir(models_dir: str, source: str, revision: str) -> Path:
    """The model's own folder: <models>/<owner>--<name>[--<subfolder>]/<revision>."""
    return Path(models_dir) / "--".join(source.split("/")) / revision


def download_checkpoint(source: str, revision: str | None, models_dir: str | None = None) -> str:
    """Like irodori_tts.inference_runtime.download_hf_checkpoint, but pinned to a revision
    and (with models_dir) into a plain folder of its own instead of the Hugging Face cache."""
    from huggingface_hub import snapshot_download

    parts = source.split("/")
    repo_id = "/".join(parts[:2])
    subfolder = "/".join(parts[2:]) or None
    if subfolder is None:
        rel = Path("model.safetensors")
        allow = ["model.safetensors", "tokenizer/*"]
    else:
        rel = Path(subfolder) / "model.safetensors"
        allow = [rel.as_posix(), f"{subfolder}/tokenizer/*", "tokenizer/*"]
    if models_dir and revision:
        target = model_dir(models_dir, source, revision)
        target.mkdir(parents=True, exist_ok=True)
        snap = Path(
            snapshot_download(
                repo_id=repo_id, revision=revision, allow_patterns=allow, local_dir=str(target)
            )
        )
    else:
        snap = Path(snapshot_download(repo_id=repo_id, revision=revision, allow_patterns=allow))
    path = snap / rel
    if not path.is_file():
        raise FileNotFoundError(f"no model.safetensors in {source}@{revision}")
    return str(path)


# What converting a voice sample takes on the card on top of the loaded model, measured
# 2026-12-30 on 5-50 s samples (0.8 GB for 5 s, 3.4 GB for 50 s, about 0.5 GB of it the
# converter itself), and what must stay free for the reading after it.
SAMPLE_MIB_PER_SECOND = 62
SAMPLE_MIB_SPARE = 1536


def card_free_mib() -> int | None:
    """What is really free on the card, other Windows programs counted (torch's own number
    leaves them out under WSL). None when it can't be read."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total,memory.used", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=20, check=True,
        ).stdout.splitlines()[0]
        total, used = (int(x) for x in out.split(","))
        return total - used
    except Exception:  # noqa: BLE001 - unknown room counts as no room
        return None


def sample_fits(seconds: float, free_mib: int | None) -> bool:
    return free_mib is not None and free_mib >= seconds * SAMPLE_MIB_PER_SECOND + SAMPLE_MIB_SPARE


def convert_samples_where_they_fit(codec) -> None:
    """A voice sample is converted once, before the first sentence. On a card other programs
    fill, that pushed the card over its memory: Windows swapped it and the first sentence never
    came (2026-12-30, a 50 s sample). So: on the card, as always, when there is room, and the
    memory given back at once; else on the processor (about 15 s for 50 s of sample)."""
    convert = codec.encode_waveform  # where the converter is: moved for the processor
    home = codec.device

    def encode(waveform, sample_rate, **options):
        seconds = waveform.shape[-1] / float(sample_rate)
        free = card_free_mib()
        if sample_fits(seconds, free):
            try:
                return convert(waveform, sample_rate, **options)
            except torch.cuda.OutOfMemoryError:
                pass
            finally:
                torch.cuda.empty_cache()
        t0 = time.perf_counter()
        threads = torch.get_num_threads()
        # At most half of the processor, so the PC stays usable.
        torch.set_num_threads(max(1, min(threads, (os.cpu_count() or 2) // 2)))
        try:
            codec.model.to("cpu")
            codec.device = torch.device("cpu")
            return convert(waveform, sample_rate, **options)
        finally:
            codec.model.to(home)
            codec.device = home
            torch.set_num_threads(threads)
            log("sample-on-processor " + json.dumps({
                "seconds": round(seconds, 1), "freeMiB": free, "took": round(time.perf_counter() - t0, 1),
            }))

    codec.encode_waveform = encode


def load_runtime(model: str, revision: str | None, precision: str, models_dir: str | None = None):
    from irodori_tts.inference_runtime import InferenceRuntime, RuntimeKey

    t0 = time.perf_counter()
    ckpt = download_checkpoint(model, revision, models_dir)
    t_download = time.perf_counter() - t0
    device = "cuda" if torch.cuda.is_available() else "cpu"
    runtime = InferenceRuntime.from_key(
        RuntimeKey(
            checkpoint=ckpt,
            model_device=device,
            model_precision=precision,
            codec_device=device,
            codec_precision="fp32",
        )
    )
    if device == "cuda":
        convert_samples_where_they_fit(runtime.codec)
    return runtime, {"downloadSeconds": round(t_download, 2), "loadSeconds": round(time.perf_counter() - t0 - t_download, 2)}


def request_for(runtime, text: str, *, caption: str | None, ref: str | None, seed: int):
    from irodori_tts.inference_runtime import SamplingRequest, resolve_cfg_scales

    cfg = runtime.model_cfg
    use_speaker = bool(cfg.use_speaker_condition_resolved and ref)
    use_caption = bool(cfg.use_caption_condition and caption)
    text_s, caption_s, speaker_s, _ = resolve_cfg_scales(
        cfg_guidance_mode="independent",
        cfg_scale_text=3.0,
        cfg_scale_caption=3.0,
        cfg_scale_speaker=5.0,
        cfg_scale=None,
        use_caption_condition=use_caption,
        use_speaker_condition=use_speaker,
    )
    return SamplingRequest(
        text=text,
        caption=caption if use_caption else None,
        ref_wav=ref if use_speaker else None,
        no_ref=not use_speaker,
        cfg_scale_text=text_s,
        cfg_scale_caption=caption_s,
        cfg_scale_speaker=speaker_s,
        seed=seed,
    )


def split_sentences(text: str) -> list[str]:
    """Split after 。！？!? (with closing brackets that follow). Good enough for samples;
    the real jobs get sentences from the server (the reader's own boundaries)."""
    out, cur, i = [], [], 0
    closers = "」』）)】〉》\"'"
    while i < len(text):
        cur.append(text[i])
        if text[i] in "。！？!?":
            while i + 1 < len(text) and text[i + 1] in closers:
                i += 1
                cur.append(text[i])
            out.append("".join(cur))
            cur = []
        i += 1
    if "".join(cur).strip():
        out.append("".join(cur))
    return [s for s in (x.strip() for x in out) if s]


def pair_sentences(text: str, reading: str) -> list[tuple[str, str]]:
    """Sentence pairs (text, reading). The reading has the same sentence ends as the text
    (furigana never contains 。！？), so both split into the same number of parts."""
    a, b = split_sentences(text), split_sentences(reading)
    if len(a) != len(b):
        return [(text, reading)]
    return list(zip(a, b))


def cmd_sample(spec_path: str) -> int:
    from kana import to_kana

    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    out = Path(spec["out"])
    out.mkdir(parents=True, exist_ok=True)
    pauses = spec.get("pauses", {"sentenceMs": 300, "paragraphMs": 700})
    if torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    log(f"loading {spec['model']}@{spec.get('revision')} {spec['precision']}")
    runtime, load_stats = load_runtime(spec["model"], spec.get("revision"), spec["precision"])
    stats = {
        "model": spec["model"],
        "revision": spec.get("revision"),
        "precision": spec["precision"],
        "irodoriCommit": os.environ.get("IRODORI_COMMIT"),
        "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        "caption": bool(runtime.model_cfg.use_caption_condition),
        "speaker": bool(runtime.model_cfg.use_speaker_condition_resolved),
        **load_stats,
        "items": [],
    }
    if torch.cuda.is_available():
        stats["vramAfterLoadMiB"] = round(torch.cuda.memory_reserved() / 2**20)

    for item in spec["items"]:
        name = item["name"]
        caption = item.get("caption")
        ref = item.get("ref")
        if caption and not runtime.model_cfg.use_caption_condition:
            log(f"skip {name}: this model has no voice descriptions")
            continue
        if ref and not runtime.model_cfg.use_speaker_condition_resolved:
            log(f"skip {name}: this model takes no reference clip")
            continue
        seed = int(item.get("seed", 1234))
        batch = max(1, int(item.get("batch", 1)))
        # Units in reading order: (text, spoken, pause after in ms or None at the very end).
        units: list[tuple[str, str, int | None]] = []
        paragraphs = item["paragraphs"]
        for pi, para in enumerate(paragraphs):
            pairs = []
            for p in para:
                if item.get("whole"):
                    # One model call for the whole paragraph (a voice sample: one voice throughout).
                    pairs.append((p["text"], p.get("reading", p["text"])))
                else:
                    pairs.extend(pair_sentences(p["text"], p.get("reading", p["text"])))
            for si, (text, reading) in enumerate(pairs):
                spoken = to_kana(reading) if item.get("kana") else text
                if si < len(pairs) - 1:
                    gap = pauses["sentenceMs"]
                elif pi < len(paragraphs) - 1:
                    gap = pauses["paragraphMs"]
                else:
                    gap = None
                units.append((text, spoken, gap))

        # Warm-up call (CUDA kernels, caches), not counted in the speed.
        runtime.synthesize(request_for(runtime, "こんにちは。", caption=caption, ref=ref, seed=seed))
        if torch.cuda.is_available():
            torch.cuda.synchronize()
            torch.cuda.reset_peak_memory_stats()

        audios: list[torch.Tensor] = []
        gen_per_unit: list[float] = []
        sample_rate = None
        t_gen = 0.0
        for b0 in range(0, len(units), batch):
            group = units[b0 : b0 + batch]
            reqs = [request_for(runtime, u[1], caption=caption, ref=ref, seed=seed) for u in group]
            if batch > 1:
                for r in reqs:
                    r.decode_mode = "batch"
            t0 = time.perf_counter()
            results = runtime.synthesize_batch(reqs)
            dt = time.perf_counter() - t0
            t_gen += dt
            for res in results:
                audio = res.audio.detach().to("cpu", torch.float32)
                if audio.ndim == 1:
                    audio = audio.unsqueeze(0)
                sample_rate = res.sample_rate
                audios.append(audio)
                gen_per_unit.append(dt / len(group))
            log(f"{name} sentences {b0 + 1}-{b0 + len(group)} of {len(units)} in {dt:.2f}s")

        chunks: list[torch.Tensor] = []
        cues = []
        t_audio = 0.0
        for (text, spoken, gap), audio, g in zip(units, audios, gen_per_unit):
            secs = audio.shape[-1] / sample_rate
            cues.append({"start": round(t_audio, 3), "end": round(t_audio + secs, 3), "text": text, "spoken": spoken, "genSeconds": round(g, 2)})
            chunks.append(audio)
            t_audio += secs
            if gap is not None:
                n = int(sample_rate * gap / 1000)
                chunks.append(torch.zeros((audio.shape[0], n)))
                t_audio += n / sample_rate
        from irodori_tts.inference_runtime import save_wav

        save_wav(out / f"{name}.wav", torch.cat(chunks, dim=-1), sample_rate)
        speech = sum(c["end"] - c["start"] for c in cues)
        entry = {
            "name": name,
            "sentences": len(cues),
            "audioSeconds": round(t_audio, 2),
            "speechSeconds": round(speech, 2),
            "generateSeconds": round(t_gen, 2),
            "speechPerSecond": round(speech / t_gen, 2) if t_gen else None,
            "sampleRate": sample_rate,
            "batch": batch,
        }
        if torch.cuda.is_available():
            entry["peakAllocatedMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
            entry["peakReservedMiB"] = round(torch.cuda.max_memory_reserved() / 2**20)
        (out / f"{name}.json").write_text(json.dumps({**entry, "cues": cues}, ensure_ascii=False, indent=1), encoding="utf-8")
        stats["items"].append(entry)
        log(f"done {name}: {json.dumps(entry, ensure_ascii=False)}")

    if torch.cuda.is_available():
        stats["peakAllocatedMiB"] = round(torch.cuda.max_memory_allocated() / 2**20)
        stats["peakReservedMiB"] = round(torch.cuda.max_memory_reserved() / 2**20)
    (out / "stats.json").write_text(json.dumps(stats, ensure_ascii=False, indent=1), encoding="utf-8")
    log("stats " + json.dumps(stats, ensure_ascii=False))
    return 0


def _synthesize_group(runtime, units, *, caption):
    """One batch of (text, reference clip, seed) units; on running out of GPU memory, the
    batch is split."""
    reqs = [request_for(runtime, t, caption=caption, ref=ref, seed=seed) for t, ref, seed in units]
    if len(reqs) > 1:
        for r in reqs:
            r.decode_mode = "batch"
    try:
        return [r.audio for r in runtime.synthesize_batch(reqs)], runtime
    except torch.cuda.OutOfMemoryError:
        if len(units) == 1:
            raise
        torch.cuda.empty_cache()
        half = len(units) // 2
        a, _ = _synthesize_group(runtime, units[:half], caption=caption)
        b, _ = _synthesize_group(runtime, units[half:], caption=caption)
        return a + b, runtime


def _write_atomic(path: Path, write) -> None:
    tmp = path.with_name(f".{path.name}.part")
    write(tmp)
    os.replace(tmp, path)


def sentence_units(sentences, *, whole: bool, ref, seed: int, voices: dict | None):
    """The units the model reads, in order: (sentence index, reading, reference clip, seed).
    A sentence with "segments" gives one unit per segment, with the voice its key names
    (an unknown key reads with the default voice)."""
    if whole:
        return [(0, "".join(s["reading"] for s in sentences), ref, seed)]
    units = []
    for i, s in enumerate(sentences):
        segments = s.get("segments") or []
        if not segments:
            units.append((i, s["reading"], ref, seed))
            continue
        for seg in segments:
            v = (voices or {}).get(seg.get("voice")) or {}
            units.append((i, seg["reading"], v.get("voice") or ref, int(v.get("seed", seed))))
    return units


def read_sentences(
    runtime,
    sentences,
    *,
    caption,
    ref,
    seed: int,
    pauses: dict,
    batch: int,
    whole: bool,
    last_gap_ms: int,
    on_progress=None,
    voices: dict | None = None,
):
    """Reads one chapter (or one read-aloud batch): every sentence's reading (or each of its
    segments, session 4) turned into kana and synthesized in batches, each unit's audio kept
    apart so a sentence's start and end are exact; a sentence's segments are joined with
    pauses.dialogueMs, the sentences with the pauses (sentence, paragraph, and `last_gap_ms`
    after the last). Returns (audio float32 mono, sample rate, cues [[startMs, endMs], ...]
    one per sentence, spoken one per sentence)."""
    import numpy as np

    from kana import to_kana

    units = sentence_units(sentences, whole=whole, ref=ref, seed=seed, voices=voices)
    unit_spoken = [to_kana(u[1]) for u in units]
    unit_audio = []
    sample_rate = None
    for b0 in range(0, len(units), batch):
        group = [(unit_spoken[k], units[k][2], units[k][3]) for k in range(b0, min(len(units), b0 + batch))]
        got, _ = _synthesize_group(runtime, group, caption=caption)
        for a in got:
            a = a.detach().to("cpu", torch.float32)
            if a.ndim > 1:
                a = a.mean(dim=0)
            unit_audio.append(a.numpy())
        if sample_rate is None:
            sample_rate = int(runtime.codec.sample_rate)
        if on_progress:
            on_progress(min(len(units), b0 + len(group)), len(units))
    sr = sample_rate or 48000
    # Each sentence's audio: its units joined with the pause between narration and dialogue.
    gap_inside = np.zeros(int(sr * int(pauses.get("dialogueMs", 150)) / 1000), dtype=np.float32)
    count = 1 if whole else len(sentences)
    audios = [[] for _ in range(count)]
    spoken_parts = [[] for _ in range(count)]
    for (i, _r, _ref, _seed), a, sp in zip(units, unit_audio, unit_spoken):
        if audios[i] and len(gap_inside):
            audios[i].append(gap_inside)
        audios[i].append(a)
        spoken_parts[i].append(sp)
    audios = [np.concatenate(x) if x else np.zeros(0, dtype=np.float32) for x in audios]
    spoken = ["".join(x) for x in spoken_parts]
    pieces = []
    cues = []
    t = 0
    for i, a in enumerate(audios):
        start = t
        pieces.append(a)
        t += len(a)
        cues.append([round(start * 1000 / sr), round(t * 1000 / sr)])
        last = i == len(audios) - 1
        if last:
            gap = last_gap_ms
        elif not whole and sentences[i].get("paragraphEnd"):
            gap = pauses.get("paragraphMs", 700)
        else:
            gap = pauses.get("sentenceMs", 300)
        n = int(sr * gap / 1000)
        if n > 0:
            pieces.append(np.zeros(n, dtype=np.float32))
            t += n
    audio = np.clip(np.concatenate(pieces), -1.0, 1.0)
    return audio, sr, cues, spoken


def write_part(out: Path, name: str, audio, sr: int, cues, spoken) -> int:
    """`<name>.flac` (48 kHz mono PCM 16) and `<name>.json` ({durationMs, cues, spoken}),
    each written atomically. Returns the length in ms."""
    import soundfile as sf

    _write_atomic(
        out / f"{name}.flac",
        lambda p: sf.write(str(p), audio, sr, format="FLAC", subtype="PCM_16"),
    )
    duration_ms = round(len(audio) * 1000 / sr)
    meta = {"durationMs": duration_ms, "cues": cues, "spoken": spoken}
    _write_atomic(
        out / f"{name}.json",
        lambda p: p.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8"),
    )
    return duration_ms


def cmd_run(job_path: str) -> int:
    job = json.loads(Path(job_path).read_text(encoding="utf-8"))
    out = Path(job["out"])
    out.mkdir(parents=True, exist_ok=True)
    pauses = job["pauses"]
    batch = max(1, int(job.get("batch", 8)))
    caption = job.get("caption") or None
    ref = job.get("voice") or None
    seed = int(job.get("seed", 1234))
    whole = bool(job.get("whole"))
    voices = job.get("voices") or None
    model = job["model"]

    log("stage downloading")
    log("stage loading")
    runtime, load_stats = load_runtime(
        model["source"], model["revision"], job.get("precision", "bf16"), job.get("modelsDir")
    )
    caps = {
        "description": bool(runtime.model_cfg.use_caption_condition),
        "clip": bool(runtime.model_cfg.use_speaker_condition_resolved),
        **load_stats,
    }
    log("model " + json.dumps(caps))
    if caption and not caps["description"]:
        log("error This model can't make a voice from a description")
        return 3
    if ref and not caps["clip"]:
        log("error This model can't copy a voice clip")
        return 3
    log("stage generating")

    chapters = job["chapters"]
    for ci, chapter in enumerate(chapters):

        def progress(done: int, total: int, ci=ci, chapter=chapter) -> None:
            log(
                "progress "
                + json.dumps(
                    {
                        "chapter": chapter["index"],
                        "chapterNumber": ci + 1,
                        "chapters": len(chapters),
                        "done": done,
                        "total": total,
                    }
                )
            )

        audio, sr, cues, spoken = read_sentences(
            runtime,
            chapter["sentences"],
            caption=caption,
            ref=ref,
            seed=seed,
            pauses=pauses,
            batch=batch,
            whole=whole,
            last_gap_ms=pauses.get("chapterMs", 0),
            on_progress=progress,
            voices=voices,
        )
        # A whole read (a voice sample) has one sentence: one cue.
        name = f"part-{int(chapter['index']):04d}"
        duration_ms = write_part(out, name, audio, sr, cues, spoken)
        log("chapter-done " + json.dumps({"index": chapter["index"], "durationMs": duration_ms}))
    return 0


def cmd_serve() -> int:
    """Season 2 Phase 12 session 3: the voice process the worker keeps loaded (read-aloud and
    Enrich clips). Reads one JSON request per line on stdin:

      {"op": "load", "model": {"source", "revision"}, "precision": "bf16", "modelsDir": "/models"}
          loads the model (once; another model replaces it), then one warm-up call;
          prints "TTSU loaded {description, clip, downloadSeconds, loadSeconds}".
      {"op": "read", "id": "...", "sentences": [{text, reading, paragraphEnd, segments?}],
       "voice": path|null, "voices": {key: {"voice": path, "seed": n}}|null,
       "caption": null, "seed": 1, "pauses": {...}, "batch": 8, "whole": false,
       "lastGapMs": 300, "out": "/work/out", "name": "b-12"}
          reads like one chapter of `run` (read_sentences), writes <out>/<name>.flac + .json,
          prints "TTSU read-done {id, durationMs}" or "TTSU read-error {id, error}".
      {"op": "quit"}  exits.

    A failed request is reported and the process goes on (CUDA out of memory frees the cache).
    """
    runtime = None
    loaded = None
    log("stage ready-for-requests")
    for line in sys.stdin:
        line = line.strip()
        if not line:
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
            model = req["model"]
            key = (model["source"], model["revision"], req.get("precision", "bf16"))
            if loaded == key:
                log("loaded " + json.dumps({"already": True}))
                continue
            try:
                runtime = None
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                log("stage loading")
                runtime, load_stats = load_runtime(
                    model["source"], model["revision"], key[2], req.get("modelsDir")
                )
                # Warm-up call (CUDA kernels, caches), so the first request is quick.
                runtime.synthesize(request_for(runtime, "こんにちは。", caption=None, ref=None, seed=1))
                loaded = key
                caps = {
                    "description": bool(runtime.model_cfg.use_caption_condition),
                    "clip": bool(runtime.model_cfg.use_speaker_condition_resolved),
                    **load_stats,
                }
                if torch.cuda.is_available():
                    caps["vramMiB"] = round(torch.cuda.memory_reserved() / 2**20)
                log("loaded " + json.dumps(caps))
            except Exception as exc:  # noqa: BLE001 - the worker shows the reason
                runtime = None
                loaded = None
                text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
                log("load-error " + json.dumps({"error": f"{type(exc).__name__}: {text}"[:500]}))
            continue
        if op == "read":
            rid = req.get("id")
            if runtime is None:
                log("read-error " + json.dumps({"id": rid, "error": "No model is loaded"}))
                continue
            try:
                caption = req.get("caption") or None
                ref = req.get("voice") or None
                if caption and not runtime.model_cfg.use_caption_condition:
                    raise ValueError("This model can't make a voice from a description")
                if ref and not runtime.model_cfg.use_speaker_condition_resolved:
                    raise ValueError("This model can't copy a voice clip")
                out = Path(req["out"])
                out.mkdir(parents=True, exist_ok=True)

                def progress(done: int, total: int, rid=rid) -> None:
                    log("progress " + json.dumps({"id": rid, "done": done, "total": total}))

                audio, sr, cues, spoken = read_sentences(
                    runtime,
                    req["sentences"],
                    caption=caption,
                    ref=ref,
                    seed=int(req.get("seed", 1234)),
                    pauses=req.get("pauses", {}),
                    batch=max(1, int(req.get("batch", 8))),
                    whole=bool(req.get("whole")),
                    last_gap_ms=int(req.get("lastGapMs", 0)),
                    on_progress=progress,
                    voices=req.get("voices") or None,
                )
                duration_ms = write_part(out, req["name"], audio, sr, cues, spoken)
                log("read-done " + json.dumps({"id": rid, "durationMs": duration_ms}))
            except Exception as exc:  # noqa: BLE001 - the worker shows the reason
                import traceback

                traceback.print_exc()
                if isinstance(exc, torch.cuda.OutOfMemoryError):
                    torch.cuda.empty_cache()
                text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
                log("read-error " + json.dumps({"id": rid, "error": f"{type(exc).__name__}: {text}"[:500]}))
            continue
        log("serve-error " + json.dumps({"error": f"unknown op {op!r}"}))
    return 0


def cmd_check() -> int:
    ok = torch.cuda.is_available()
    print(json.dumps({"cuda": ok, "gpu": torch.cuda.get_device_name(0) if ok else None, "torch": torch.__version__}))
    return 0 if ok else 1


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="ttsu_tts.py")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sample")
    s.add_argument("--spec", required=True)
    r = sub.add_parser("run")
    r.add_argument("--job", required=True)
    sub.add_parser("serve")
    sub.add_parser("check")
    args = ap.parse_args(argv)
    if args.cmd == "sample":
        return cmd_sample(args.spec)
    if args.cmd == "serve":
        return cmd_serve()
    if args.cmd == "run":
        try:
            return cmd_run(args.job)
        except Exception as exc:  # noqa: BLE001 - the worker shows the reason
            import traceback

            traceback.print_exc()
            text = str(exc).splitlines()[0] if str(exc) else type(exc).__name__
            log(f"error {type(exc).__name__}: {text}"[:500])
            return 1
    return cmd_check()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
