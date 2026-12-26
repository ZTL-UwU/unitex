# The LaTeX engine of unitex for browsers, VERSION

| File                    | Is                                                     | Licence        |
| ----------------------- | ------------------------------------------------------ | -------------- |
| `host.wasm`, `host.mjs` | LuaHBTeX from TeX Live 2026, changed by `luatex.patch` | GPL 2 or later |
| `core.wasm`, `tex/`     | The core of realtime-tex, changed by `rtex.patch`      | MIT            |
| `hash.wasm`             | A checksum of the engine's memory                      | MIT            |

`NOTICES.txt` has the notices and licences of everything inside, except for Rust's
standard library, which is in `NOTICES-rust.html`.

The complete source is in `rtex-engine-VERSION-source.tar`, which is published
beside this package: TeX Live's sources (`TEXLIVE`), realtime-tex at
commit `RTEX_COMMIT`, both patches and the scripts
that build these files again, byte for byte. Whoever passes the engine on has to
offer that source too.
