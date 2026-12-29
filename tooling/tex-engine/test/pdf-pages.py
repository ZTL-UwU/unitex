"""Fingerprint PDF painting operators and page resources after backend shipout."""
import hashlib
import json
import re
import sys
from collections import defaultdict
from functools import lru_cache
import pymupdf


def pages(data):
    doc = pymupdf.open(stream=data, filetype="pdf")
    destinations = defaultdict(list)
    for name, target in sorted(doc.resolve_names().items()):
        destinations[target["page"]].append((name, target))

    @lru_cache(None)
    def stream(ref):
        return hashlib.sha256(doc.xref_stream(ref) or b"").hexdigest()

    for p in doc:
        # Keep named references as names. Moving a target changes the page
        # containing the destination, not every link to that destination.
        links = []
        for link in p.get_links():
            link.pop("xref", None)
            if "nameddest" in link:
                for key in ("page", "to", "zoom"):
                    link.pop(key, None)
            links.append(link)
        fonts = sorted((alias, re.sub(r"^[A-Z]{6}\+", "", name), kind, encoding)
                       for _, _, kind, name, alias, encoding in p.get_fonts())
        images = sorted((name, w, h, bpc, cs, stream(ref), stream(mask) if mask else None)
                        for ref, mask, w, h, bpc, cs, _, name, *_ in p.get_images())
        forms = sorted((name, str(rect), stream(ref))
                       for ref, name, _, rect in p.get_xobjects())
        h = hashlib.sha256(p.read_contents())
        h.update(repr((p.rect, fonts, links, destinations[p.number], images, forms)).encode())
        yield h.hexdigest()


if __name__ == "__main__":
    print(json.dumps(list(pages(sys.stdin.buffer.read()))))
