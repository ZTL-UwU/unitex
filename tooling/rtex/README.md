# The LaTeX engine for browsers

`build.sh` makes the engine that [docs/RTEX_MIGRATION.md](../../docs/RTEX_MIGRATION.md) plans to use instead of Texyon: LuaHBTeX and the core of realtime-tex as WebAssembly.

    sh tooling/rtex/build.sh <empty folder outside the repository>

It needs Linux on x86-64, Docker, curl, git, patch, tar with xz and the checksum programs of coreutils, about 7 GB, and 5 to 20 minutes. The files are then in `out/`:

| File                               | Is                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `rtex-engine-<version>.tgz`        | The engine as a package, with its licences                                       |
| `rtex-engine-<version>-source.tar` | Everything it was built from. Whoever passes the engine on has to offer this too |

## The same bytes everywhere

The sources, both containers, Rust's standard library and the crates are pinned by checksum. Everything is downloaded first, and the engine is then compiled without network. `build.sh` ends with an error if the result differs from `checksums.txt`. The workflow [Engine](../../.github/workflows/engine.yml) runs it for each pull request that changes this folder.

After a change, run it, look at what changed, and put the checksums that it prints into `checksums.txt`. Raise `version` in `build.sh` too. A format of LaTeX works only with the engine that made it, so the TeX Live bundle has to be built again.

## From the published source

`rtex-engine-<version>-source.tar` contains this folder as `recipe/`, and both sources beside it. Then only the containers, Rust's standard library and the crates are downloaded:

    tar -xf rtex-engine-<version>-source.tar && cd rtex-engine-<version>-source
    TEXLIVE_SOURCE=texlive-20260301-source.tar.xz RTEX_SOURCE=realtime-tex.tar sh recipe/build.sh <empty folder>

## Publishing

Run the workflow _Engine_ on `main` by hand with _publish_ on. It builds the engine once more and puts both archives into a release of the repository.

## Files

| File                                     | Does                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `luatex.patch`                           | Lets LuaTeX return to its host between two commands and go on later, and lets the host stop it. GPL 2 or later, like LuaTeX. The engine as a whole is under the GPL 3 or later, because of MetaPost's library |
| `tick.c`                                 | How LuaTeX asks the host                                                                                                                                                                                      |
| `rtex.patch`                             | Runs realtime-tex's core without threads, processes and pipes, and keeps less in memory. MIT, like realtime-tex                                                                                               |
| `hash.c`                                 | A checksum of blocks of the engine's memory, to find what changed since a snapshot                                                                                                                            |
| `engine.sh`, `core.sh`, `pack.sh`        | The steps inside the containers                                                                                                                                                                               |
| `start-again.mjs`                        | Changes to the script that Emscripten writes                                                                                                                                                                  |
| `notices.mjs`, `licences/`, `package.md` | The licences and the README of the package                                                                                                                                                                    |
| `smoke.mjs`                              | Runs the finished engine without TeX Live                                                                                                                                                                     |

Where the changes come from: the reports on [R2](../../docs/spikes/R2-snapshots.md), [R3](../../docs/spikes/R3-core-without-threads.md) and [R3b](../../docs/spikes/R3b-memory.md).
