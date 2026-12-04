"""PC program 1.5.4: copies the page readers' models from the shared models folder (/models, a
Windows folder: a model loads from it in a minute or more) into the Docker volume mounted at /fast
(seconds), where book.py looks for them first:

  /models/hf/hub/models--PaddlePaddle--PaddleOCR-VL, kernels--*, /models/hf/modules  -> /fast/hf/...
  /models/manga-ocr-base/<revision>                                                -> /fast/manga-ocr-base/<revision>
  /models/cache/manga-ocr/comictextdetector.pt                                     -> /fast/cache/manga-ocr/
  Qwen3-VL-8B's one snapshot, only when /fast/qwen3-vl-8b is missing (another Windows account)

Each copy goes to `<name>.part` first, every file is checked byte for byte (SHA-256) against its
source, and only then renamed into place, so book.py never sees half a copy. A copy already in place
is left as it is. Only writes under /fast.

    python fast_models.py
"""
import glob
import hashlib
import os
import shutil
import sys


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 22), b''):
            h.update(chunk)
    return h.hexdigest()


def files_under(root):
    if os.path.isfile(root):
        return ['']
    out = []
    for d, _, names in os.walk(root):
        for n in names:
            out.append(os.path.relpath(os.path.join(d, n), root))
    return sorted(out)


def copy(src, dst):
    if os.path.exists(dst):
        print(f'in place  {dst}', flush=True)
        return
    if not os.path.exists(src):
        print(f'missing   {src} (nothing to copy)', flush=True)
        return
    part = dst + '.part'
    if os.path.isdir(part):
        shutil.rmtree(part)
    elif os.path.exists(part):
        os.remove(part)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.isfile(src):
        shutil.copyfile(src, part)
    else:
        shutil.copytree(src, part, symlinks=False)
    names = files_under(src)
    if names != files_under(part):
        sys.exit(f'{dst}: the copy has other files than {src}')
    for n in names:
        a, b = os.path.join(src, n) if n else src, os.path.join(part, n) if n else part
        if sha(a) != sha(b):
            sys.exit(f'{dst}: {n or os.path.basename(src)} differs from its source')
    os.rename(part, dst)
    print(f'copied    {dst} ({len(names)} files, checked)', flush=True)


def main():
    copy('/models/hf/hub/models--PaddlePaddle--PaddleOCR-VL', '/fast/hf/hub/models--PaddlePaddle--PaddleOCR-VL')
    for k in sorted(glob.glob('/models/hf/hub/kernels--*')):
        copy(k, '/fast/hf/hub/' + os.path.basename(k))
    copy('/models/hf/modules', '/fast/hf/modules')
    for rev in sorted(glob.glob('/models/manga-ocr-base/*')):
        copy(rev, '/fast/manga-ocr-base/' + os.path.basename(rev))
    copy('/models/cache/manga-ocr/comictextdetector.pt', '/fast/cache/manga-ocr/comictextdetector.pt')
    snaps = glob.glob('/models/hf/hub/models--Qwen--Qwen3-VL-8B-Instruct/snapshots/*')
    if os.path.exists('/fast/qwen3-vl-8b'):
        print('in place  /fast/qwen3-vl-8b', flush=True)
    elif len(snaps) == 1:
        copy(snaps[0], '/fast/qwen3-vl-8b')
    else:
        print(f'Qwen3-VL-8B: {len(snaps)} snapshots in /models (expected 1); not copied', flush=True)
    print('done', flush=True)


if __name__ == '__main__':
    main()
