# R5: TeX Live for LuaLaTeX

**All 12 pages had the same text and page breaks as native LuaLaTeX.**
The starter template took 57 requests and 8,742,238 bytes on its first
pass, then no requests or bytes on its second. These are response bodies,
including the manifest and index. The engine itself was already local.

The 4,229 packages give 157,694 files. With the format, font name database
and kpathsea directory listing that is 157,697 files and 3,412,350,210 bytes.
There are 22,419 objects totalling 1,774,238,296 bytes, including the
manifest, licences and index. The local version file takes another 65 bytes.

| File | Bytes |
|---|---:|
| Format | 5,654,533 |
| Font name database, gzip | 227,146 |
| Path index, JSON | 12,685,109 |
| Path index, gzip | 1,929,499 |
| Path lookup in Chromium 161 | 21,452,000 |

The last figure is the change in V8 heap after garbage collection with only
the lookup map retained. It excludes download buffers, the mounted file
system and the engine. The font database has 2,811 file records.

## What goes in

The [build](../../tooling/texlive/build.sh) takes the 1 March 2026
[TeX Live release](https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2026/).
It checks both signed SHA-512 lists against the [TeX Live key](https://tug.org/texlive/verify.html)
and the pinned hashes. The small `extra` archive supplies the package database.
From `texmf` it copies only regular files named in that database. No installer runs.

- LaTeX, LuaLaTeX, LuaTeX, generic and plain macros, including pictures used by packages.
- OpenType, TrueType and Type 1 fonts, metrics, virtual fonts, maps and encodings.
- Lua modules that packages keep under `scripts`, and MetaPost's macros for luamplib.
- TeX configuration, hyphenation, MakeIndex files, and BibTeX's styles and shared databases.
- No documentation or source trees, programs, separate formats for other engines or system fonts.

The package list with TeX Live's licence labels is a separate gzip JSON object.
It includes LPPL, OFL, public domain, GPL and other licences. We skip unknown and
nonfree labels, and packages that are only under the AGPL or EUPL. Only TeX Live's own configuration, tables and hyphenation packages
are allowed without a catalogue label. Keep the original release, notices and
corresponding sources available when distributing. The bundle stays outside the
repository and the app builds.

The supplied WebAssembly engine dumps `lualatex.fmt`, then runs a fontspec
document to have luaotfload scan the bundled fonts. The build fixes the clock,
time zone, file times and order. Two runs produced identical format and name
database bytes. A final minimal article tells us which macro files to group at
startup, 59 files in one request. Other files share a pack with neighbours in their folder up to 128 KiB.
Larger files stand alone. Each pack uses gzip if it saves bytes.

### Font caches

luaotfload parses an OpenType font once and keeps the result as a `.luc` file.
Since 1 January 2027 the bundle has such a cache for 119 fonts, before for eight
of Latin Modern. Without one, a font is parsed again in each session. In unitex
TeX it was even parsed again for each letter, if the document first uses it after
the cursor, because going back to a checkpoint also removes the cache.

| Fonts | Caches | New ones, as served | Time to parse them all |
|---|---:|---:|---:|
| Latin Modern, all sizes and styles | 72 | 2,614,296 | 3.9 s |
| Latin Modern Math | 1 | 197,036 | 0.1 s |
| TeX Gyre | 33 | 2,459,147 | 2.7 s |
| TeX Gyre Math | 5 | 832,132 | 0.8 s |
| Fandol, for `ctex` | 8 | 1,259,450 | 5.2 s |

- **Each cache is an object of its own.** A document loads those of the fonts it
  selects: 44 KB for a text font, and about 200 KB for one with maths or Chinese.
- **A font with a cache is only loaded when a page shows a glyph of it,** also in
  the preview, which draws the glyphs of the font. One that a package merely
  selects costs just its cache. Before, it was always loaded, to be parsed.
- **Names and file names find the same cache,** because luaotfload names it after
  the file. So do node and base mode, the usual features, and fake bold and slanted
  fonts. HarfBuzz mode writes caches of another kind, under a hash of the path,
  and reads the font anyway. They are not in the bundle. Nor are the Haranoaji
  fonts, which `luatexja` uses without `ctex`.
- **Everything else is the same.** Apart from 111 new caches, only the manifest and
  the index differ from the bundle before, `77fda76f…`. Two builds in separate
  folders gave the same bytes. There are now 22,539 objects with 1,781,941,979
  bytes, and the gzipped index has 5,380 bytes more.

Before and after with unitex TeX in Node, medians of five runs each, in turn. The
files come from a local disk, so this leaves out the line. A letter is typed in the
first paragraph, which is before the footnotes, headings and maths.

| Document | First page | PDF done | A letter | Objects | MB |
|---|---:|---:|---:|---:|---:|
| One line | 749 → 755 ms | 818 → 822 ms | 19 → 19 ms | 10 → 10 | 9.8 → 9.8 |
| Text with one footnote | 998 → 775 ms | 1,311 → 875 ms | 234 → 47 ms | 16 → 18 | 10.1 → 10.2 |
| Article with footnotes, headings and maths | 1,407 → 987 ms | 2,078 → 1,162 ms | 392 → 70 ms | 35 → 41 | 11.2 → 11.5 |
| New project | 1,172 → 1,057 ms | 2,053 → 1,675 ms | 33 → 35 ms | 64 → 65 | 11.3 → 11.4 |
| `unicode-math` | 1,745 → 1,507 ms | 2,580 → 2,094 ms | 33 → 23 ms | 31 → 31 | 10.7 → 10.9 |
| TeX Gyre Pagella | 1,517 → 1,030 ms | 1,646 → 1,127 ms | 30 → 29 ms | 20 → 22 | 10.4 → 10.7 |
| `ctexart` | 6,517 → 3,167 ms | 7,149 → 3,476 ms | 349 → 137 ms | 54 → 58 | 24.4 → 25.1 |

Objects and MB are what the engine asks for, with the manifest, the index and its
own format.

A font costs 70 ms per letter only if the cursor is before its first use. So in the
built app, in Chromium, the new project types as fast as before in both engines, a
median of about 60 ms in unitex TeX and 30 ms in realtime-tex. The preface of the
263-page FPGA book has a footnote, and the chapter on FIR filters did not wait for
a font before either. One run each, medians of ten letters at 900 ms and twenty at
130 ms, from the key to the change of the page:

| FPGA book, unitex TeX | 900 ms apart | 130 ms apart |
|---|---:|---:|
| Preface | 179 → 103 ms | 99 → 43 ms |
| Preface, private window | 174 → 104 ms | 118 → 60 ms |
| Chapter on FIR filters | 93 → 85 ms | 86 → 89 ms |
| Chapter on FIR filters, private window | 80 → 89 ms | 83 → 86 ms |

Fifteen documents, with fonts by name and by file, both modes, HarfBuzz, maths,
`ctex` and `luatexja`, gave the same PDF byte for byte with both bundles in
realtime-tex's engine.

## Reading it in R6

Use the hash in `version` as the bundle id. Keep it with the engine.
Fetch each object by `GET /api/v1/texlive/<sha256>` on the app's origin.
Anyone may read it. Only successes are immutable for a year. Without a local folder,
a bucket or a pinned HTTPS mirror the server returns 404. Each object is at most 32 MiB.
The route has the same limits as the package proxy, with its own queue.

1. Verify the SHA-256 of the bytes received, before decompressing. The version
   names an uncompressed JSON manifest. Require `schema: 1` and check that
   `engine` matches the SHA-256 of `host.wasm` before using the format.
2. Fetch `index` from the manifest. Gunzip and parse JSON. Each row is
   `[hash, gzip, [[absolutePath, size], ...]]`. Unpack the object once if
   `gzip` is 1. Files follow each other without padding in the order listed.
3. Use the full paths and `/texmf-dist/ls-R` so kpathsea decides between
   duplicate names. See [the environment and mount](../../tooling/texlive/engine.mjs)
   and [lookup](../../tooling/texlive/lookup.mjs). Keep the TeX tree read-only
   and the cache under `/var/lib/texmf` writable inside the sandbox.
   The proof keeps downloaded objects in memory. R6 can use its file store.

With a bucket or an HTTPS mirror the server only fetches the pinned manifest and
objects it names, directly or through the verified index. A missing or
invalid response gives 503, and an upstream rate limit gives 429. Both
carry `Retry-After`. The local mirror test also read the real startup pack,
format and name database through two loopback servers. An upload rehearsal
with a stand-in for rclone of an earlier bundle verified 22,178 objects followed by the manifest.
No bundle was published.

## Check

Follow [the hosting guide](../SELF_HOSTING.md#optional-tex-live-files-for-lualatex)
to build. From the repository root with the dependencies installed, native
LuaLaTeX, BibTeX, MakeIndex, pdftotext and Playwright Chromium:

```sh
node tooling/texlive/proof.mjs /path/to/engine /srv/texlive
node tooling/texlive/memory.mjs /srv/texlive
```

The proof starts the server with PGlite on a free loopback port. The Node child
running WebAssembly has no network permission. Its parent accepts only hashes
and fetches from this one server with redirects disabled. Each pass starts a
fresh engine. The second gets the auxiliary files and the same object cache.
The comparison checks all text and page breaks from pdftotext.

### Recorded run

25 December 2026. Node 26.15.1. Both the prototype and the installed Arch Linux
LuaHBTeX reported 1.24.0, TeX Live 2026. Both ran with the same source date
in UTC. No adjustment to the resulting text was needed.

- Engine 0.0.11-unitex.1 of `tooling/rtex`, SHA-256 `d430cdec2b32f21b5e1e1d0ce438cbc060da50db8e18a48d1b46e39a8c92ac1b`
- Bundle id `a9a4b3aa3f1807ba0c905cd68ff61432ac73ceb9cbb7d00fedbaa7be4d4c7c80`

The cache starts empty and is shared down this table. Every second pass
had zero requests. All eleven cases together took 93 requests and 9,720,640 bytes.

| Document | Pages | First pass requests | Bytes |
|---|---:|---:|---:|
| New project template | 1 | 57 | 8,742,238 |
| Article | 1 | 1 | 116,404 |
| LuaLaTeX version | 1 | 0 | 0 |
| Images | 1 | 0 | 0 |
| Multiple files | 1 | 0 | 0 |
| Index | 2 | 1 | 24,180 |
| BibTeX | 1 | 0 | 0 |
| BibLaTeX without Biber | 1 | 10 | 224,809 |
| Undefined reference | 1 | 0 | 0 |
| Fontspec with Latin Modern Roman by name | 1 | 3 | 88,307 |
| Packages luamplib and citation-style-language | 1 | 21 | 524,702 |

The template and BibTeX sample use a bibliography prepared by native BibTeX.
The index sample gets its index from native MakeIndex. Running those tools in
the browser is R8. The Biber sample runs without Biber on both sides and has
unresolved citations. The two XeTeX samples need XeTeX primitives or xeCJK.
The error samples are meant to fail.
