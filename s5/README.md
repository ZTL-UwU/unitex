# S5 throwaway Chromium probe

Run here with Node 26, kpsewhich (Libertinus Serif Regular/Bold and NewCMMath Regular),
NotoSansCJK-Regular.ttc at the path in run.mjs and pdftotext.

```sh
npm install --no-package-lock
npx playwright install --only-shell chromium
for p in cetz-0.3.4 oxifmt-0.2.1; do
  curl -fsSL "https://packages.typst.org/preview/$p.tar.gz" -o "/tmp/s5-$p.tar.gz"
done
flock -w 540 ~/.cache/unitex-heavy.lock node run.mjs 8 100
```

Use 7 or 8 for stable or rc4. Run each command under the same lock.
Use 1 or 100 for page count, or evict for rc4 with cache eviction on 100 pages.
Repeat three times. Times are ms. Memory columns are compiler and renderer WASM bytes.
The first line gives one, five and fifteen minute load averages.
Other modes are sizes, probe (samples and PDF), nocjk, packages and stop.
Modes vector (skipped merge), raw and strip (current with and without prefix)
intentionally provoke renderer panics. Expect a nonzero exit.
