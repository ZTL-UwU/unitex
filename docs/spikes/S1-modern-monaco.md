# S1: modern-monaco without a CDN

**Yes.** `modern-monaco` 0.5.0 runs entirely from our own files, in a production Vite 8 build and in a packaged Electron app. Vite can bundle it, but only with two small workarounds. Without them it silently loads its editor from esm.sh, or runs without its worker.

**Decide before C4 starts:** Microsoft's `monaco-editor` 0.58.0 with Shiki passed the same browser checks and needed neither workaround. I would use it instead. See [Staying or moving](#staying-or-moving).

Two findings change the plan whichever is chosen:

- The Typst grammar that modern-monaco loads by default is broken. Everything after the first code block loses its colours.
- The gnuplot grammar, which LaTeX embeds, is GPL 3.0. We must leave it out.

Tested on 23 December 2026 on Linux x64 with Vite 8.4.5, Chromium 161, Firefox 162 and Electron 45.8.2 (Chromium 156).

## Results

These are for the recommended setup, with the policy below and every outside request blocked and recorded.

| Check | Chromium | Firefox | Electron, packaged |
|---|---|---|---|
| Outside requests | None | None | None |
| Policy violations | None | None | None |
| Two editors on one page | Works | Works | Works |
| Editor worker runs and answers | Works | Works | Works |
| Diff view, computed in the worker | Works | Works | Works |
| LaTeX, with Python and YAML inside | Works | Works | Works |
| Typst, with Python inside | Works | Works | Works |
| Light and dark theme switch both editors | Works | Works | Works |
| Find widget and its icons | Works | Works | Works |
| Typing, undo and redo with real key events | Works | Works | Works |
| Model exists and can undo before any editor | Works | Works | Works |
| Closed editors and models are freed | Yes | Yes | Yes |
| Closed diff views are freed | Only with a workaround | Only with a workaround | Yes, tested only with the workaround |

The worker check looks at a real worker's replies, including to `$computeDiff`, and fails if Monaco warns that it fell back to the main thread.

In Electron the renderer had `sandbox` and `contextIsolation` on and `nodeIntegration` off. The page saw no `require` or `process`. Linux reported the process as sandboxed (seccomp filter, own process namespace). The origin was `app://unitex`. The unpackaged app and the Vite dev server passed too. The dev server ran without a policy.

## Recommended setup

Let Vite bundle everything. There is no import map, no `cdn` option and no inline script.

**1. A Vite plugin.** modern-monaco loads its editor from a URL that it works out while running, so Vite cannot see it. The plugin turns it into a normal import and stops the build if the library changes.

```ts
const hidden = /import\(\s*\/\* webpackIgnore: true \*\/\s*editorCoreModuleUrl\s*\)/

export const modernMonaco = (): Plugin => ({
  name: "modern-monaco",
  enforce: "pre",
  transform: {
    // The dev server adds `?v=…` to the path.
    filter: { id: /modern-monaco\/dist\/core\.mjs(\?|$)/ },
    handler(code) {
      if (!hidden.test(code)) throw new Error("modern-monaco changed how it loads its editor core")
      return { code: code.replace(hidden, `import("./editor-core.mjs")`), map: null }
    },
  },
})
// Also: optimizeDeps: { exclude: ["modern-monaco"] }, worker: { format: "es" }
```

**2. Our own worker and grammar loader.**

```ts
import EditorWorker from "modern-monaco/editor-worker-main?worker"
import { init } from "modern-monaco/core"
import { initShiki } from "modern-monaco/shiki"

const highlighter = await initShiki({ themes: [light, dark] }) // JSON from tm-themes
highlighter.loadGrammarFromCDN = async (...ids) => {
  // Called when a language is first used. Load it and all it embeds in one call.
  await highlighter.loadLanguage(...(await Promise.all(missingGrammars(ids).map(loadGrammar))))
}
const monaco = await init({ highlighter, defaultTheme: "github-light" })
// After init(), which replaces MonacoEnvironment. The worker starts on first use.
globalThis.MonacoEnvironment.getWorker = () => new EditorWorker()
```

`loadGrammar` is a dynamic `import()` of one JSON file, so each grammar is its own chunk.

**3. Electron.** Register the scheme before the app is ready, and send the policy as a header from `protocol.handle`.

```js
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
])
```

`standard` gives the page a real origin, so `'self'` and workers behave as on the web.

### Why not the other ways

| Way | Result |
|---|---|
| No preparation | Requests esm.sh. |
| Bundled, but with the library's own worker | Vite inlines a 124-byte file that imports a missing one. The worker fails and the diff view does not appear, even after 15 seconds. |
| Editor served unbundled, with an import map and the `cdn` option | Works in all three environments, except for Typst. Larger, and has the limits below. |

Limits of the `cdn` option:

- The library fixes the versions in the URLs: `tm-grammars` 1.31.15 and `tm-themes` 1.12.2.
- The files must be at the root of an origin, because the library drops any path.
- One missing grammar file turns off all LaTeX highlighting, without an error. I tested this with gnuplot.
- Typst uses the broken grammar.

## Content security policy

This is the strictest policy I found. It works in all three environments:

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self';
style-src 'self' 'unsafe-inline'; font-src data:; img-src data:;
base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

I removed sources one at a time in Chromium and Firefox:

| Without | What happens |
|---|---|
| `'wasm-unsafe-eval'` | The editor does not start. |
| `'unsafe-inline'` for style elements | The checks did not finish within 5 seconds. |
| `'unsafe-inline'` for style attributes | Lines are drawn on top of each other. |
| `font-src data:` | Icons are missing. |
| `img-src data:` | Blocked images, such as the line under an error. |
| `worker-src` | The worker is blocked and the diff view does not appear. |

`connect-src 'self'` is there because the library fetches `onig.wasm`. The app will need to add its own sources, such as WebSockets.

**Import map:** the recommended setup has none. The unbundled one works even if the policy blocks its import map, because the library only reads the text. A hash avoids the violation.

**Trusted Types** (tried in Chromium only): with any policy name allowed, only our `new Worker(url)` was refused. It would need its own policy.

## Grammars

Use `tm-grammars` 1.32.22 or later. 1.32.0 still has the broken Typst grammar. 1.32.22 has the one from Tinymist.

**The list for C5, 25 files, 1.6 MB, 180 kB with gzip:**

| Language | Files |
|---|---|
| LaTeX (17) | latex tex css haskell html java javascript julia lua python ruby rust scala shellscript typescript xml yaml |
| Typst (23) | typst bibtex c cpp go json r sql, and LaTeX's list without tex and haskell |
| Plain TeX (2) | tex r |
| BibTeX (1) | bibtex |

- **Where it comes from:** `embedded` in the `tm-grammars` index. For these four languages it matches the `include` entries in the grammar files exactly, so a script can use either and compare them. `scripts/grammars.mjs` on the prototype branch does this.
- **One level is enough.** LaTeX embeds 17 languages directly. Following every level gives 68 files and 2.7 MB, only for languages inside languages inside LaTeX.
- **Typst is a choice.** It embeds 57 languages (2.6 MB). I kept the common ones. The rest show as plain text.
- **A grammar left out does no harm** with our loader. Its blocks are plain text and the rest is unaffected.
- **Licences:** gnuplot is GPL 3.0 and is left out. Of the rest, 22 are MIT, haskell is BSD 3-Clause and typst is Apache 2.0. The index gives none for yaml; its source repository has a short permissive notice. The script should refuse GPL, and stop on a missing licence that nobody has approved.
- **Notices:** `NOTICE` in each package is split into blocks that start with `Files:`, so a script can copy the ones we need.
- **Not coloured:** Typst's `*bold*` and `_italic_`. The Tinymist authors switched these rules off as buggy.

## Sizes and times

| | Bundled | Unbundled | `monaco-editor` |
|---|---|---|---|
| Build output | 7.0 MB | 11.3 MB | Not compared |
| Editor core | 4.4 MB, 1.14 MB gzip | 8.6 MB, 1.62 MB gzip | 4.2 MB, 1.07 MB gzip, with the page's own code |
| Sent to open LaTeX and Typst, gzip | 1.63 MB | 2.12 MB | 1.61 MB |

The packaged Electron app is 292 MB, nearly all of it Electron.

Milliseconds from the start of loading the page, median of cold starts (five in browsers, four in Electron), on a fast desktop with a local server. A real network adds the download time. I did not time the first key press.

| | Chromium | Firefox | Electron |
|---|---|---|---|
| Bundled: text visible | 278 | 521 | 433 |
| Bundled: LaTeX coloured | 441 | 743 | 604 |
| Unbundled: text visible | 299 | 545 | 470 |
| Unbundled: LaTeX coloured | 423 | 682 | 596 |

## Notes for C2

- `createModel` works before any editor exists.
- `undo`, `redo`, `canUndo`, `canRedo` and `pushStackElement` are public methods on the model and in its types.
- Assigning a function to `model.undo` and `model.redo` is enough. Ctrl+Z and Ctrl+Y then called ours, and Monaco left the text alone.
- Typing called a replaced `pushStackElement`.
- The undo keys never called `canUndo` or `canRedo`.

## Notes for C4

- **Always pass a `Uri` to `createModel`.** Without one, modern-monaco stores a string, and the word highlighter then throws `uri.with is not a function` for new editors.
- **Always pass the language.** `.tex` maps to `tex`, not `latex`. `.bib`, `.sty` and `.cls` map to nothing.
- **Call `diffEditor.setModel(null)` before `dispose()`.** Otherwise the view, its models and its page elements stay in memory. `monaco-editor` 0.58.0 does the same.
- **Set `getWorker` after `init()`.** Anything set earlier is overwritten.
- **Colouring is asynchronous.** Embedded code is coloured slightly later, so tests must wait.
- **Themes:** load both at the start. `monaco.editor.setTheme` then switches every editor.
- **Typst has no bracket or comment rules** in the library. Neither do BibTeX and plain TeX. Add them with `setLanguageConfiguration`.
- **Both apps need the plugin.** Export it from `packages/editor`, so that no app has to know about modern-monaco.
- **IndexedDB:** the library opens a database called `modern-monaco-cache` even if nothing uses it.
- **Keep an end-to-end test that blocks outside requests.** The first version of the plugin missed the dev server, which then asked esm.sh for the editor.

## Staying or moving

A move is small. I replaced the 32-line setup file with a 23-line one that uses `monaco-editor` 0.58.0, `shiki` and `@shikijs/monaco`, both 4.8.2. The rest of the prototype did not change, and all checks passed in Chromium and Firefox.

| | `modern-monaco` | `monaco-editor` with Shiki |
|---|---|---|
| Vite | Needs the plugin and the worker override | Works as it is |
| Default source of files | esm.sh | None |
| Models without a URI | Get a string, which breaks the word highlighter | Get a real URI, according to the source |
| Loading grammars when first needed | Through the override above | We write it. The prototype loads all at the start. |
| LaTeX brackets and comments | Included | We write them |
| Policy | As above | Also needs `font-src 'self'` |

modern-monaco's own Vite support is still [an open issue](https://github.com/esm-dev/modern-monaco/issues/33), and its README says the API may change at any time.

## Changes needed in the architecture

In `docs/ARCHITECTURE.md`:

1. **Decisions, Editor:** decide between the two packages. If modern-monaco stays, drop "worker setup built in" as a reason, because that setup breaks in Vite.
2. **Editor setup, Editor code:** replace the import map with the Vite plugin and our own worker. Remove the statement that the policy has to allow an inline import map.
3. **Editor setup, Grammars and themes:** replace the `cdn` option with bundled grammar chunks. Name `tm-grammars` 1.32.22 or later. Say that gnuplot is left out, and that a missing file breaks LaTeX only with the `cdn` option.
4. **Editor setup, last paragraph, and Open risks:** Vite and Electron are now checked.
5. **Licensing:** say that some `tm-grammars` files are GPL (ada, gnuplot, nginx, org, racket) or marked only "GNU" (ahk2).

In `docs/IMPLEMENTATION_PLAN.md`, C5 no longer copies files to a public folder. It produces the grammar list, checks licences and writes the notices. It should not include "every language LaTeX embeds".

## Not tested

- Windows, macOS and Safari.
- An Electron window that is really shown. The tests drew off screen and sent keys through the DevTools protocol.
- `monaco-editor` in Electron.
- Text input through an IME, which is S3.
- Long documents, slow networks and slow computers.
- React, and hosting under a sub-path.
- Embedded languages other than Python and YAML in a browser. Lua and Rust were checked only in Node.

## Running the prototype

The code is on branch `s1-prototype`, which is never merged.

```sh
git switch s1-prototype && cd spikes/s1-modern-monaco
pnpm install && pnpm exec playwright install chromium firefox
pnpm build
pnpm test:web bundled chromium    # or firefox; add `leak` or `timing`
pnpm package && pnpm test:electron
```

Its README lists the other checks.
