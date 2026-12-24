# S1: modern-monaco without a CDN

Throwaway prototype. Never merge. The report is `docs/spikes/S1-modern-monaco.md`.

```sh
cd spikes/s1-modern-monaco
pnpm install
pnpm build                                       # all variants into dist/
pnpm test:web bundled chromium                   # or firefox; add `leak` or `timing`
pnpm package && pnpm test:electron               # packaged app, no visible window
node scripts/test-csp.mjs bundled chromium       # what each CSP source is for
node scripts/test-dev.mjs                        # Vite dev server
node scripts/grammars.mjs                        # which grammars are needed
```

Playwright needs its browsers: `pnpm exec playwright install chromium firefox`.

| Variant | What it is |
| --- | --- |
| `bundled` | Recommended: Vite bundles modern-monaco |
| `vendor` | Editor core served as it is, with an import map and the `cdn` option |
| `naive` | No preparation. Shows that outside requests are caught |
| `monaco-editor` | The way out: Microsoft's package with Shiki |

`?library-worker` as the last argument of `test:web` leaves out our worker override.
