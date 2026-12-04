"""Manga part E: read the text of one book's pages with the pipeline the user chose (option 2).

Runs inside the OCR images on the PC; the PC program (src/ocr.ts) starts one step at a time.

    python book.py mokuro <pages dir> <out.mokuro>                     (ttsu-ocr-vlm) mokuro's own page reading
    python book.py vote <pages dir> <in.mokuro> <out.mokuro> <work dir>   (ttsu-ocr-vlm) manga: each bubble read
                    again by Qwen3-VL-8B and PaddleOCR-VL, the reading most like the others kept, xy-cut order,
                    a vertical "：" read as "…"
    python book.py ndl <kind> <pages dir> <xml dir> <out.mokuro> <raw.json> [<mokuro of the same pages>]
                    (any image with Python 3) scans and art: NDLOCR-Lite's lines in its own reading order,
                    stored in the .mokuro shape; art drops lines thicker than 15 % of the page and
                    low-confidence lines mokuro doesn't also read

Progress is printed as lines `@@ {"step": ..., "done": n, "total": m}`. The settings come from the
server's claim (PIPELINES in the storage server's ocr-jobs.ts) through the environment:
OCR_DETECTOR_SIZE, OCR_MANGA_OCR (a folder), OCR_QWEN (a folder), OCR_QWEN_BATCH (bubbles read at once, grouped by length; 1 = one at a time), OCR_PADDLE (repo), OCR_PADDLE_REV,
OCR_THICK_SHARE, OCR_LOW_CONF, OCR_MOKURO_READERS (manga-ocr readers working on a book's pages at
once; 1.5.4). Only writes the named outputs and inside <work dir>.

1.5.4: the models load from the Docker volume mounted at /fast when `main.js ocr-models` has copied
them there (the same files; minutes from the Windows folder, seconds from the volume): PaddleOCR-VL's
Hugging Face cache (/fast/hf), manga-ocr (/fast/manga-ocr-base/<revision>) and the comic text
detector (/fast/cache/manga-ocr). A model without a copy there loads from /models as before.
"""
import json
import os
import re
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from collections import defaultdict

EXT = ('.jpg', '.jpeg', '.png', '.webp', '.avif')
CROP_PROMPT = ('Transcribe the Japanese text in this image exactly as printed. Vertical lines are read from top to '
               'bottom, and the lines from right to left. Keep the punctuation as printed. Leave out furigana (small '
               'readings beside kanji). Output only the text, nothing else.')


def progress(step, done, total):
    print('@@ ' + json.dumps(dict(step=step, done=done, total=total)), flush=True)


def natural(name):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', name)]


def page_files(d):
    return sorted((f for f in os.listdir(d) if f.lower().endswith(EXT)), key=natural)


def plain(o):
    if hasattr(o, 'tolist'):
        return o.tolist()
    raise TypeError(type(o).__name__)


def write_json(path, data):
    with open(path, 'x', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, default=plain)


# ------------------------------------------------------------------ text helpers (the measured rules)

def norm(s):
    return re.sub(r'\s', '', unicodedata.normalize('NFKC', s or ''))


def lev(a, b):
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def semiglobal(t, q):
    """The fewest edits that put q somewhere inside t."""
    prev = [0] * (len(t) + 1)
    for i in range(1, len(q) + 1):
        cur = [i] + [0] * len(t)
        for j in range(1, len(t) + 1):
            cur[j] = min(prev[j - 1] + (q[i - 1] != t[j - 1]), prev[j] + 1, cur[j - 1] + 1)
        prev = cur
    return min(prev)


def guard(t, ref):
    """A model's reading with its loops cut and no longer than 1.5x manga-ocr's (+4)."""
    t = re.sub(r'(.)\1{6,}', lambda m: m.group(1) * 6, t)
    t = re.sub(r'(..)\1{4,}', lambda m: m.group(1) * 3, t)
    lim = int(len(ref) * 1.5) + 4
    return t[:lim] if ref and len(t) > lim else t


def medoid(cands):
    if len(cands) == 1:
        return cands[0]
    n = [norm(c) for c in cands]
    return cands[min(range(len(cands)), key=lambda i: sum(lev(n[i], n[j]) for j in range(len(cands)) if j != i))]


def xycut(items, box=lambda it: it['box']):
    """Rows top to bottom, inside a row columns right to left (the measured story order)."""
    def gaps(its, axis):
        lo, hi = (1, 3) if axis == 'y' else (0, 2)
        iv = sorted((box(it)[lo], box(it)[hi]) for it in its)
        cuts, end = [], iv[0][1]
        for a, b in iv[1:]:
            if a > end:
                cuts.append((end + a) / 2)
            end = max(end, b)
        return cuts

    def rec(its, axis, tried):
        if len(its) <= 1:
            return its
        cuts = gaps(its, axis)
        if not cuts:
            if tried:
                return sorted(its, key=lambda x: (-box(x)[2], box(x)[1]))
            return rec(its, 'x' if axis == 'y' else 'y', True)
        lo = 1 if axis == 'y' else 0
        groups = defaultdict(list)
        for it in its:
            c = (box(it)[lo] + box(it)[lo + 2]) / 2
            groups[sum(1 for k in cuts if c > k)].append(it)
        keys = sorted(groups) if axis == 'y' else sorted(groups, reverse=True)
        out = []
        for k in keys:
            out += rec(groups[k], 'x' if axis == 'y' else 'y', False)
        return out

    return rec(list(items), 'y', False)


# ------------------------------------------------------------------ steps

def fast_models():
    """1.5.4: each model from the fast volume when its copy is there (see the top)."""
    mo = os.environ.get('OCR_MANGA_OCR', '')
    if mo.startswith('/models/') and os.path.isfile(os.path.join('/fast', mo[len('/models/'):], 'pytorch_model.bin')):
        os.environ['OCR_MANGA_OCR'] = '/fast/' + mo[len('/models/'):]
    repo, rev = os.environ.get('OCR_PADDLE', ''), os.environ.get('OCR_PADDLE_REV', '')
    if repo and rev and os.path.isdir(f"/fast/hf/hub/models--{repo.replace('/', '--')}/snapshots/{rev}"):
        os.environ['HF_HOME'] = '/fast/hf'


_reader = None
FAST_DETECTOR = '/fast/cache/manga-ocr/comictextdetector.pt'


def _start_reader(ref, size):
    global _reader
    from mokuro.manga_page_ocr import MangaPageOcr
    if os.path.isfile(FAST_DETECTOR):
        # Only the detector's folder: the rest of XDG_CACHE_HOME (torch's kernel cache) stays.
        from pathlib import Path
        from mokuro.cache import cache
        cache.root = Path(FAST_DETECTOR).parent
    _reader = MangaPageOcr(ref, detector_input_size=size)


def _read_page(path):
    return _reader(path)


def step_mokuro(pages, out):
    """mokuro's reading of each page (comic text detector, then manga-ocr line by line). With
    OCR_MOKURO_READERS > 1 that many processes read the pages at once, each with its own models
    (measured 2026-12-04: two readers do 1.5x the work in the same time, three no more; every page
    read the same as by one reader). A page's reading never depends on the other pages."""
    from mokuro import __version__ as version
    size = int(os.environ.get('OCR_DETECTOR_SIZE', '1024'))
    ref = os.environ['OCR_MANGA_OCR']
    files = page_files(pages)
    readers = max(1, min(int(os.environ.get('OCR_MOKURO_READERS', '1')), len(files)))
    result = [None] * len(files)
    if readers == 1:
        _start_reader(ref, size)
        for i, f in enumerate(files):
            result[i] = _read_page(os.path.join(pages, f))
            progress('mokuro', i + 1, len(files))
    else:
        # A process that dies (out of memory) ends the step with an error, never a hang.
        import multiprocessing
        from concurrent.futures import ProcessPoolExecutor, as_completed
        with ProcessPoolExecutor(readers, mp_context=multiprocessing.get_context('spawn'),
                                 initializer=_start_reader, initargs=(ref, size)) as pool:
            todo = {pool.submit(_read_page, os.path.join(pages, f)): i for i, f in enumerate(files)}
            for n, fut in enumerate(as_completed(todo), 1):
                result[todo[fut]] = fut.result()
                progress('mokuro', n, len(files))
    for f, r in zip(files, result):
        r['img_path'] = f
    write_json(out, dict(version=version, pages=result, settings=dict(detector_input_size=size)))


def read_crops(model_ref, crops, revision=None, four_bit=False, step='model', batch=1, sort_key=None):
    """Each crop read by a model. `batch` > 1 reads that many at once, in groups of similar
    length (`sort_key`, measured 2026-12-03: Qwen 3.1-3.4x faster, the same accuracy on the blind
    and development pages; without grouping a group waits for its longest bubble). Returns the
    text by key, whatever the order read in."""
    import torch
    from PIL import Image
    from transformers import AutoModelForImageTextToText, AutoProcessor, BitsAndBytesConfig
    kw = dict(dtype=torch.bfloat16, device_map='cuda')
    if four_bit:
        kw['quantization_config'] = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_compute_dtype=torch.bfloat16,
                                                       bnb_4bit_quant_type='nf4')
    if revision:
        kw['revision'] = revision
    proc = AutoProcessor.from_pretrained(model_ref, **({'revision': revision} if revision else {}))
    proc.tokenizer.padding_side = 'left'
    model = AutoModelForImageTextToText.from_pretrained(model_ref, **kw).eval()
    prompt = 'OCR:' if step == 'paddle' else CROP_PROMPT
    order = sorted(crops, key=lambda c: sort_key(c[0])) if batch > 1 and sort_key else list(crops)
    out = {}
    done = 0
    for i in range(0, len(order), max(1, batch)):
        group = order[i:i + max(1, batch)]
        msgs = [[{'role': 'user', 'content': [{'type': 'image', 'image': Image.open(path).convert('RGB')},
                                              {'type': 'text', 'text': prompt}]}] for _, path in group]
        inputs = proc.apply_chat_template(msgs if len(group) > 1 else msgs[0], add_generation_prompt=True,
                                          tokenize=True, return_dict=True, return_tensors='pt',
                                          **({'padding': True} if len(group) > 1 else {})).to(model.device)
        with torch.no_grad():
            gen = model.generate(**inputs, max_new_tokens=256, do_sample=False, repetition_penalty=1.05)
        raws = proc.batch_decode(gen[:, inputs['input_ids'].shape[1]:], skip_special_tokens=True)
        for (key, _), raw in zip(group, raws):
            out[key] = ''.join(t.strip() for t in raw.splitlines() if t.strip())
        done += len(group)
        progress(step, done, len(order))
    # The model's memory is given back before the next one loads (a model holds reference cycles:
    # without a collection it stayed, and a second model spilled out of the graphics memory).
    del model, proc
    import gc
    gc.collect()
    torch.cuda.empty_cache()
    return out


def step_vote(pages, src, out, work):
    """Each bubble's reading: manga-ocr's (mokuro), Qwen3-VL-8B's and, for a horizontal bubble,
    PaddleOCR-VL's; the reading most like the others is kept (`medoid`: on a tie, manga-ocr's).
    Qwen only reads where its reading can change that (OCR_QWEN_WHERE_NEEDED, on by default): a
    vertical bubble has two readings, which always tie, so manga-ocr's is kept; a horizontal one
    whose PaddleOCR-VL reading is manga-ocr's (as `medoid` compares them) keeps it whatever Qwen
    reads. So PaddleOCR-VL reads first, then Qwen the horizontal bubbles where the two differ.
    Measured 2026-12-03: the same text on every test bubble; Qwen needed for ~9 % of them."""
    from PIL import Image
    doc = json.load(open(src, encoding='utf-8'))
    os.makedirs(os.path.join(work, 'crops'), exist_ok=False)
    where_needed = os.environ.get('OCR_QWEN_WHERE_NEEDED', '1') == '1'
    crops, horizontal, mocr = [], [], {}
    for p in doc['pages']:
        im = None
        for i, b in enumerate(p['blocks']):
            key = f"{p['img_path']}#{i}"
            mocr[key] = ''.join(b['lines'])
            if where_needed and b.get('vertical'):
                continue
            if im is None:
                im = Image.open(os.path.join(pages, p['img_path'])).convert('RGB')
                W, H = im.size
            x0, y0, x1, y1 = b['box']
            pad = int(0.15 * min(x1 - x0, y1 - y0)) + 6
            path = os.path.join(work, 'crops', f"{os.path.splitext(p['img_path'])[0]}-{i:03d}.png")
            im.crop((max(0, x0 - pad), max(0, y0 - pad), min(W, x1 + pad), min(H, y1 + pad))).save(path)
            crops.append((key, path))
            if not b.get('vertical'):
                horizontal.append((key, path))
    t0 = time.time()
    qwen_batch = int(os.environ.get('OCR_QWEN_BATCH', '1'))
    paddle = read_crops(os.environ['OCR_PADDLE'], horizontal, revision=os.environ.get('OCR_PADDLE_REV'),
                        step='paddle') if horizontal else {}
    if where_needed:
        ask = [(k, path) for k, path in horizontal if norm(guard(paddle.get(k, ''), mocr[k])) != norm(mocr[k])]
    else:
        ask = crops
    qwen = read_crops(os.environ['OCR_QWEN'], ask, four_bit=True, step='qwen', batch=qwen_batch,
                      sort_key=lambda k: len(mocr.get(k, ''))) if ask else {}
    for p in doc['pages']:
        for i, b in enumerate(p['blocks']):
            key = f"{p['img_path']}#{i}"
            m = mocr[key]
            cands = [m, guard(qwen.get(key, ''), m)]
            if not b.get('vertical'):
                cands.append(guard(paddle.get(key, ''), m))
            text = medoid(cands)
            if b.get('vertical'):
                text = re.sub('[：:]+', '…', text)
            b['mokuro_lines'] = b['lines']
            b['lines'] = [text]
        p['blocks'] = xycut(p['blocks'])
    doc['settings'] = dict(doc.get('settings') or {}, vote=['manga-ocr', 'qwen3-vl-8b', 'paddleocr-vl (horizontal)'],
                           qwen_batch=qwen_batch, qwen_where_needed=where_needed, qwen_read=len(ask),
                           bubbles=len(mocr), order='xycut', vertical_colon='…', vote_seconds=round(time.time() - t0))
    write_json(out, doc)


def read_ndl_xml(path):
    s = open(path, encoding='utf-8').read()
    s = re.sub(r'&(?!amp;|lt;|gt;|quot;|apos;)', '&amp;', s)
    out = []
    for i, l in enumerate(ET.fromstring(s).iter('LINE')):
        x, y, w, h = (int(float(l.get(k))) for k in ('X', 'Y', 'WIDTH', 'HEIGHT'))
        try:
            order = float(l.get('ORDER'))
        except (TypeError, ValueError):
            order = None
        out.append(dict(box=[x, y, x + w, y + h], type=l.get('TYPE', ''), order=order, doc=i,
                        text=l.get('STRING', ''), conf=float(l.get('CONF') or 0)))
    out.sort(key=lambda l: (l['order'] is None, l['order'] or 0, l['doc']))
    return out


def step_ndl(kind, pages, xml_dir, out, raw_out, mokuro=None):
    from PIL import Image
    thick = float(os.environ.get('OCR_THICK_SHARE', '0.15'))
    low = float(os.environ.get('OCR_LOW_CONF', '0.5'))
    mk = {}
    if mokuro:
        for p in json.load(open(mokuro, encoding='utf-8'))['pages']:
            mk[p['img_path']] = norm(''.join(''.join(b['lines']) for b in p['blocks']))
    files = page_files(pages)
    result, raw = [], []
    for n, f in enumerate(files, 1):
        W, H = Image.open(os.path.join(pages, f)).size
        xml = os.path.join(xml_dir, os.path.splitext(f)[0] + '.xml')
        lines = read_ndl_xml(xml) if os.path.exists(xml) else []
        raw.append(dict(img_path=f, lines=lines))
        if kind == 'art':
            mt = mk.get(f, '')

            def confirmed(t):
                t = norm(t)
                if not mt or not t:
                    return False
                return t in mt if len(t) <= 3 else semiglobal(mt[:3000], t) <= len(t) * 0.34

            ps = min(W, H)
            lines = [l for l in lines if not min(l['box'][2] - l['box'][0], l['box'][3] - l['box'][1]) > thick * ps
                     and not (l['conf'] < low and not confirmed(l['text']))]
        blocks = [dict(box=l['box'], vertical=(l['box'][3] - l['box'][1]) > (l['box'][2] - l['box'][0]),
                       lines=[l['text']], font_size=min(l['box'][2] - l['box'][0], l['box'][3] - l['box'][1]),
                       lines_coords=[], conf=l['conf'], ndl_type=l['type']) for l in lines]
        result.append(dict(img_path=f, img_width=W, img_height=H, blocks=blocks))
        progress('convert', n, len(files))
    write_json(out, dict(version='ndlocr-lite', pages=result,
                         settings=dict(kind=kind, art_filters=kind == 'art', thick_share=thick, low_conf=low)))
    write_json(raw_out, dict(pages=raw))


def main(argv):
    cmd = argv[0]
    fast_models()
    if cmd == 'mokuro':
        step_mokuro(argv[1], argv[2])
    elif cmd == 'vote':
        step_vote(argv[1], argv[2], argv[3], argv[4])
    elif cmd == 'ndl':
        step_ndl(argv[1], argv[2], argv[3], argv[4], argv[5], argv[6] if len(argv) > 6 else None)
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
