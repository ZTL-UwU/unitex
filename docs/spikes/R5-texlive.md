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
