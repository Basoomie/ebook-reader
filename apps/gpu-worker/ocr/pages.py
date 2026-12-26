"""Manga part E: the pages of an image-only EPUB, in reading order, with their manifest.

The pages are the pictures the book's spine documents show, the reader's own rule
(storage server `cleanup/formats/check.ts` `pictureRefs`: an <img src> or an SVG <image href>;
a stylesheet's url() never loads in the reader). Each page is written as NNNN.<ext> (1-based,
spine order), so mokuro's natural sort of the file names IS the reading order. The manifest
pairs each NNNN with the picture inside the EPUB by path and SHA-256, so the OCR's text boxes
can be put on the right page later even after Calibre rewrites the EPUB's metadata.

    python pages.py <book.epub> <out dir> [list.json]
                                               writes <out>/pages/NNNN.ext and <out>/manifest.json

A book whose first package gives no page at all (Open Manga Format: one document that draws
the pages with a script, and a second package whose spine is the pictures themselves) is read
again, package by package as META-INF/container.xml lists them, with a spine entry that is
itself a picture counted as a page; the first package that gives pages is the book. The
storage server's page list does the same (`src/pages/book-pages.ts` `readPackage`). A book
whose first package gives a page is read exactly as before.

list.json (optional, `{"pictures": [path in the file, ...]}`: the pictures of the storage
server's page list, in reading order): every picture of it that the reading above did not find
is added as a page after the others (a page whose picture is its background, a bare picture
between documents, a picture named under another extension). The pages found above keep their
numbers and files; the text is matched to pages by the picture's path, never by the number.

Only the standard library. Never writes outside <out>.
"""
import hashlib
import json
import os
import posixpath
import re
import struct
import sys
import zipfile
from urllib.parse import unquote

IMAGE = re.compile(r"\.(jpe?g|png|gif|webp|bmp|avif|jxl|tiff?|svg)$", re.I)
# Pictures mokuro reads (mokuro/volume.py get_img_paths); others are listed, not written.
MOKURO_EXT = {".jpg", ".jpeg", ".png", ".webp", ".avif"}
MAX_PAGE_BYTES = 32 * 1024 * 1024
IMG = re.compile(r"<img\b[^>]*?\bsrc\s*=\s*[\"']([^\"']+)[\"']", re.I)
SVG_IMAGE = re.compile(r"<(?:svg:)?image\b[^>]*?\b(?:xlink:)?href\s*=\s*[\"']([^\"']+)[\"']", re.I)
ITEM = re.compile(r"<item\b[^>]*>", re.I)
ITEMREF = re.compile(r"<itemref\b[^>]*\bidref\s*=\s*[\"']([^\"']+)[\"']", re.I)
ATTR = lambda name: re.compile(r"\b" + name + r"\s*=\s*[\"']([^\"']+)[\"']", re.I)
ID, HREF = ATTR("id"), ATTR("href")
FULL_PATH = re.compile(r"full-path\s*=\s*[\"']([^\"']+)[\"']", re.I)


def picture_refs(markup):
    out = []
    # Document order across both kinds (the TS version lists <img> first, then <image>; a page
    # holds one picture, so the order between kinds only matters for a page with both).
    found = [(m.start(), m.group(1)) for m in IMG.finditer(markup)]
    found += [(m.start(), m.group(1)) for m in SVG_IMAGE.finditer(markup)]
    for _, ref in sorted(found):
        bare = ref.strip().split("#")[0].split("?")[0]
        if IMAGE.search(bare):
            out.append(bare)
    return out


def resolve(frm, ref):
    try:
        r = unquote(ref, errors="strict")
    except Exception:
        r = ref
    p = posixpath.normpath(posixpath.join(posixpath.dirname(frm), r))
    return p[2:] if p.startswith("./") else p


def image_size(data):
    """(width, height) for JPEG, PNG, WebP, GIF; None when not read (AVIF etc.)."""
    try:
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", data[16:24])
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return struct.unpack("<HH", data[6:10])
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            kind = data[12:16]
            if kind == b"VP8X":
                return (1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little"))
            if kind == b"VP8 ":
                w, h = struct.unpack("<HH", data[26:30])
                return (w & 0x3FFF, h & 0x3FFF)
            if kind == b"VP8L":
                b = int.from_bytes(data[21:25], "little")
                return ((b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1)
        if data[:2] == b"\xff\xd8":
            i = 2
            while i < len(data) - 9:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", data[i + 5 : i + 9])
                    return (w, h)
                if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                i += 2 + struct.unpack(">H", data[i + 2 : i + 4])[0]
    except Exception:
        return None
    return None


def main(epub, out, listed=None):
    pages_dir = os.path.join(out, "pages")
    os.makedirs(pages_dir, exist_ok=False)
    h = hashlib.sha256()
    with open(epub, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    epub_sha = h.hexdigest()
    with zipfile.ZipFile(epub) as z:
        names = set(z.namelist())
        if "META-INF/container.xml" not in names:
            return pictures_zip(z, epub_sha, pages_dir, out)
        images = {n for n in names if IMAGE.search(n)}
        container = z.read("META-INF/container.xml").decode("utf-8", "replace")
        packages = [m.group(1) for m in FULL_PATH.finditer(container)]
        opf_path = packages[0]
        pages, skipped, shown = [], [], set()

        def shown_by(package, spine_pictures):
            """(document, picture) for every picture the package's spine shows, in order."""
            opf = z.read(package).decode("utf-8", "replace")
            items = {}
            for m in ITEM.finditer(opf):
                i, hr = ID.search(m.group(0)), HREF.search(m.group(0))
                if i and hr:
                    items[i.group(1)] = resolve(package, hr.group(1))
            spine = [items[m.group(1)] for m in ITEMREF.finditer(opf) if m.group(1) in items]
            out = []
            for doc in spine:
                if doc not in names:
                    continue
                if spine_pictures and doc in images:
                    out.append((None, doc))
                    continue
                info = z.getinfo(doc)
                if info.file_size > MAX_PAGE_BYTES:
                    continue
                markup = z.read(doc).decode("utf-8", "replace")
                for ref in picture_refs(markup):
                    pic = resolve(doc, ref)
                    if pic in images:
                        out.append((doc, pic))
            return out

        found = shown_by(opf_path, False)
        if not found:
            for package in packages:
                if package not in names:
                    continue
                found = shown_by(package, True)
                if found:
                    opf_path = package
                    break
        if listed:
            try:
                with open(listed, encoding="utf-8") as f:
                    wanted = json.load(f).get("pictures") or []
            except (OSError, ValueError):
                wanted = []
            have = {pic for _, pic in found}
            for pic in wanted:
                if isinstance(pic, str) and pic in images and pic not in have:
                    have.add(pic)
                    found.append((None, pic))
        for doc, pic in found:
            shown.add(pic)
            ext = posixpath.splitext(pic)[1].lower()
            data = z.read(pic)
            entry = {
                "doc": doc,
                "path": pic,
                "sha256": hashlib.sha256(data).hexdigest(),
                "bytes": len(data),
                "size": image_size(data),
            }
            if ext not in MOKURO_EXT:
                entry["skipped"] = "format"
                skipped.append(entry)
                continue
            n = len(pages) + 1
            entry["page"] = n
            entry["file"] = "%04d%s" % (n, ".jpg" if ext == ".jpeg" else ext)
            with open(os.path.join(pages_dir, entry["file"]), "wb") as w:
                w.write(data)
            pages.append(entry)
        manifest = {
            "source": "calibre-epub",
            "epub_sha256": epub_sha,
            "epub_bytes": os.path.getsize(epub),
            "opf": opf_path,
            "pictures_in_epub": len(images),
            "pictures_not_on_a_page": sorted(images - shown),
            "pages": pages,
            "skipped": skipped,
        }
        body = json.dumps(manifest, ensure_ascii=False, sort_keys=True).encode("utf-8")
        manifest["manifest_sha256"] = hashlib.sha256(body).hexdigest()
        with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as w:
            json.dump(manifest, w, ensure_ascii=False, indent=1)
    print("pages %d skipped %d pictures %d" % (len(pages), len(skipped), len(images)))


def pictures_zip(z, zip_sha, pages_dir, out):
    """12b: a ZIP of page pictures named NNNN.<ext> by their place in the book (the server's page
    reading of a book not in the library): the pages in name order, the manifest as for an EPUB."""
    pages = []
    for name in sorted(n for n in z.namelist() if IMAGE.search(n) and "/" not in n):
        ext = posixpath.splitext(name)[1].lower()
        data = z.read(name)
        entry = {"doc": None, "path": name, "sha256": hashlib.sha256(data).hexdigest(),
                 "bytes": len(data), "size": image_size(data)}
        if ext not in MOKURO_EXT:
            continue
        entry["page"] = len(pages) + 1
        entry["file"] = name if ext != ".jpeg" else name[:-5] + ".jpg"
        with open(os.path.join(pages_dir, entry["file"]), "wb") as w:
            w.write(data)
        pages.append(entry)
    manifest = {"source": "pages-zip", "epub_sha256": zip_sha, "pages": pages, "skipped": []}
    body = json.dumps(manifest, ensure_ascii=False, sort_keys=True).encode("utf-8")
    manifest["manifest_sha256"] = hashlib.sha256(body).hexdigest()
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as w:
        json.dump(manifest, w, ensure_ascii=False, indent=1)
    print("pages %d (pictures zip)" % len(pages))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
