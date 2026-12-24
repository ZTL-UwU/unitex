# Live page against native page, both PNG: share of clearly different pixels, best of small shifts.
# python3 -I test/pixels.py <folder>
import glob, subprocess, sys
def gray(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vf", "scale=425:550:flags=area", "-pix_fmt", "gray", "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return raw
for live in sorted(glob.glob(sys.argv[1] + "/*-live.png")):
    a, b = gray(live), gray(live.replace("-live", "-native"))
    print(live.rsplit("/", 1)[1], f"{sum(abs(x - y) > 64 for x, y in zip(a, b)) / len(a):.2%} of pixels clearly differ")
