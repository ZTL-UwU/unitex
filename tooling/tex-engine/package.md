# The TeX engine of unitex for browsers, VERSION

| File                                                                | Is                                                                                    | Licence        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------- |
| `luatex.wasm`, `luatex.mjs`                                         | LuaHBTeX from TeX Live 2026, changed by `luatex.patch`, `record.h` and `bridge.c`     | GPL 3 or later |
| `protocol.mjs`, `sources.mjs`, `tex/pages.lua`                      | Connect the engine with its host                                                      | GPL 2 or later |
| `tex/page-list.lua`, `page-list-walk.lua` and `page-list-fonts.lua` | Write what a page draws as a list. From realtime-tex, changed by unitex on 2026-12-29 | MIT            |
| `tex/page-list-drawings.lua`                                        | Writes the images, saved boxes and PDF operators of a page into its list              | MIT            |
| `tick.c`                                                            | How LuaTeX asks its host whether to stop                                              | MIT            |

LuaTeX itself is under the GPL 2 or later, but the library of MetaPost in it needs
version 3. unitex made its changes to LuaTeX between 2026-12-25 and 2026-12-31.

`NOTICES.txt` has the notices and licences of everything inside.

The complete source is in `tex-engine-VERSION-source.tar`, which is published
beside this package: TeX Live's sources (`TEXLIVE`), our changes, and the scripts
that build these files again, byte for byte. Whoever passes the engine on has to
offer that source too. `recipe/README.md` in it says how to build from it, how a
host uses the engine, and what is downloaded besides: the compiler, as a container.
