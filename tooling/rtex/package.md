# The LaTeX engine of unitex for browsers, VERSION

| File                                           | Is                                                                                | Licence        |
| ---------------------------------------------- | --------------------------------------------------------------------------------- | -------------- |
| `host.wasm`, `host.mjs`                        | LuaHBTeX from TeX Live 2026, changed by `luatex.patch`                            | GPL 3 or later |
| `live.wasm`, `live.mjs`                        | LuaHBTeX with the additional changes in `live.patch`, `bridge.c` and `record.inc` | GPL 3 or later |
| `protocol.mjs`, `sources.mjs`, `tex/pages.lua` | Host and page adapters for the checkpoint engine                                  | GPL 2 or later |
| `core.wasm`, `tex/`                            | The core of realtime-tex, from the fork of unitex                                 | MIT, BSD       |
| `hash.wasm`                                    | A checksum of the engine's memory                                                 | MIT            |

LuaTeX itself is under the GPL 2 or later, but the library of MetaPost in it needs
version 3. unitex made its changes on 2026-12-25, 2026-12-26 and 2026-12-28.

`NOTICES.txt` has the notices and licences of everything inside, except for Rust's
standard library, which is in `NOTICES-rust.html`.

The complete source is in `rtex-engine-VERSION-source.tar`, which is published
beside this package: TeX Live's sources (`TEXLIVE`),
`luatex.patch`, the live engine sources, https://github.com/ZTL-UwU/realtime-tex at commit
`RTEX_COMMIT`, and the scripts that build
these files again, byte for byte. `UNITEX.md` in the fork lists what unitex
changed there. Whoever passes the engine on has to offer that source too.
`recipe/README.md` in it says how to build from those sources, and what is
downloaded besides: the compilers, as containers, Rust's standard library for
WebAssembly, and the crates of realtime-tex.
