"""Rasterizes a PDF's pages into a noisy, slightly rotated 'scan' (PNG per page).
Usage: python3 make_scan.py IN.pdf OUT_PREFIX"""
import sys, subprocess, glob, random
from PIL import Image, ImageFilter
src, prefix = sys.argv[1], sys.argv[2]
subprocess.run(['pdftoppm', '-r', '200', '-gray', '-png', src, prefix + '-raw'], check=True)
random.seed(7)
for k, f in enumerate(sorted(glob.glob(prefix + '-raw-*.png'))):
    im = Image.open(f).convert('L')
    im = im.rotate(0.9, resample=Image.BICUBIC, expand=False, fillcolor=255)
    im = im.filter(ImageFilter.GaussianBlur(0.6))
    px = im.load()
    w, h = im.size
    for _ in range(w * h // 1000):
        x, y = random.randrange(w), random.randrange(h)
        px[x, y] = random.choice((0, 90, 200))
    im.save(f'{prefix}-{k + 1}.jpg', quality=80)
