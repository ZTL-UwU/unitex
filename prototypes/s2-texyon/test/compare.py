# Compare two PDFs page by page at 50 dpi: python3 -I compare.py ours.pdf native.pdf
import subprocess, sys
from concurrent.futures import ThreadPoolExecutor
def pages(path):
    raw = subprocess.run(["pdftoppm", "-r", "50", "-gray", path], capture_output=True, check=True).stdout
    out, i = [], 0
    while i < len(raw):
        head = []
        while len(head) < 4:
            j = i
            while raw[j] not in b" \n\t": j += 1
            head.append(raw[i:j]); i = j + 1
        w, h = int(head[1]), int(head[2])
        out.append((w, h, raw[i:i + w * h])); i += w * h
    return out
a, b = ThreadPoolExecutor(2).map(pages, sys.argv[1:3])
print(len(a), "and", len(b), "pages")
different = []
for n, (x, y) in enumerate(zip(a, b), 1):
    if x == y: continue
    big = sum(abs(p - q) > 64 for p, q in zip(x[2], y[2])) if x[:2] == y[:2] else -1
    different.append((n, big))
print("identical pages", min(len(a), len(b)) - len(different), "; pages with clearly different pixels", [d for d in different if d[1] != 0][:40])
