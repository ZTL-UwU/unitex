# Implementation plan

How we build [the architecture](ARCHITECTURE.md), split into tasks for coding agents. Written 23 December 2026.

Status: approved 23 December 2026. Phases 0 and 1 are done, and phase 2 has started. Opus runs at `high` effort at most.

## Who does what

| Agent | T3 Code target | Gets | Never gets |
|---|---|---|---|
| **Opus 5.6** | `claudeAgent` / `claude-opus-5-6` | All UI, shared interfaces, sync, compilers, Electron, anything security-related | |
| **Astra 6.3** | `codex` / `gpt-6.3-astra` | Parsers, adapters and test suites with a clear spec | UI, shared interfaces, sandboxing |
| **Neon 4** | `antigravity` / `gemini-4-neon` | Fixtures, asset scripts, Dockerfiles, presets, docs, and from phase 2 adapters and proxies with a clear spec | UI, paths that users choose, sandboxing, sign-in |

Why this split:

- **Opus 5.6** gives the best quality for the money in one [three-way comparison of Artificial Analysis scores](https://www.digitalapplied.com/blog/claude-opus-5-6-vs-gpt-6-3-astra-vs-gemini-4-neon): at a little over $2 a task it scored 61.2, against 57.6 for Astra and 50.5 for Neon.
- **Astra 6.3** tests its own work without being asked. [One reviewer](https://flaviocopes.com/gpt-6-3-astra.md) saw it add regression tests and write a differential fuzzer. It also [writes about 60% more code](https://www.sonarsource.com/blog/openai-gpt-6-3-astra-evaluation/) than Astra 6.2 for the same tasks, so its tasks are kept narrow. At $8 in and $40 out per million tokens, it is not a way to save money.
- **Neon 4** is the cheapest per token, but [one test](https://www.mindstudio.ai/blog/gemini-4-neon-vs-claude-opus-gpt-6-2) found seven symlink escapes in a container tool it wrote, and code for an API that had been shut down. Our project folder and LaTeX worker have exactly those risks. Neon's tasks must check current documentation, and Opus reviews them.

These are blog tests, not our own. After phase 1, compare how much rework each agent needed and adjust.

**UI** means `packages/ui`, `packages/app-ui`, `packages/preview`, the page code in `apps/web` and `apps/desktop`, editor themes, and all text users see in the app. Only Opus edits these. If another agent's task turns out to need a UI change, it stops and reports it.

## Changes to the architecture

Applied: F2 wrote all seven into `ARCHITECTURE.md`, which is the place to read them. The list stays as a record.

Checking the packages and hosts turned up seven points.

1. **The Monaco binding moves from step 2 to step 1.** Step 1 already stores text in `Y.Text`, so its editor needs the binding.
2. **`Session` needs a `commands()` method.** LaTeX completion in the browser uses Texyon's command list, and the interface has no way to ask for it.
3. **Browser Typst needs a plan for packages and fonts.** The architecture has the server cache Texyon's packages but says nothing about Typst's. The same proxy should cover both.
4. **Texyon's live pages are images.** Its live preview gives SVG or bitmaps. LibrePaper, which already uses it, reports that selecting and searching text needs the PDF viewer. Our viewer needs a clear way to switch to the full PDF.
5. **Texyon's two parts have different licences.** The npm package `@texyon/wasm` 0.4.0 has an MIT wrapper and an AGPL engine file. The licence check must look at files, not only package names.
6. **Typst 0.15.1 in the browser depends on a release candidate.** typst.ts 0.8.0 is at rc4, from 9 November. S5 chooses between it and 0.7.0.
7. **Hono is now at version 5.** Start on 5 unless Better Auth or Hocuspocus does not support it. B1 checks.

## Phase 0: foundation and prototypes

F1 and F2 run alone, in that order. The rest can then overlap, within the limits in [How the work runs](#how-the-work-runs). S2 and S5 measure speed, so nothing else heavy runs beside them. Prototype code is thrown away; what we keep is a short report in `docs/spikes/`.

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| F1 | Workspace scaffold | Opus | medium | none |
| F2 | Shared interfaces | Opus | high | F1 |
| S1 | modern-monaco in Vite and Electron | Opus | high | F1 |
| S2 | Texyon on a long document | Opus | high | F1 |
| S3 | IME input during remote edits | Opus | high | F1 |
| S4 | LaTeX isolation without gVisor | Opus | xhigh | F1 |
| S5 | typst.ts version, packages and fonts | Astra | medium | F1 |
| Q1 | Sample projects | Neon | medium | F1 |

**F1. Workspace scaffold.** Run the shadcn command in a scratch folder and move the result here, keeping `README.md`, `assets` and `.git`. Create every package from the architecture as an empty stub, so later tasks do not edit workspace files. Add strict TypeScript, Vitest, Playwright, CI, exact version pins, import rules between packages, and an `AGENTS.md` with the rules below.
*Done when:* a clean clone installs, builds and tests with one command each, and importing the editor outside `packages/editor` fails lint.

**F2. Shared interfaces.** Types and Zod schemas for the project model, storage, compiler API, diagnostics and server messages, plus a fake compiler that other tasks test against.
*Done when:* the fake compiler can produce every `CompileEvent`, and the same contract test suite can run against any driver or storage adapter.

**S1. modern-monaco.** Production Vite build and packaged Electron app, with grammars and themes served by us and outside requests blocked.
*Done when:* two editors, the worker, the diff view and both languages work in each, or the report says how to serve the files unbundled.

**S2. Texyon.** Use a real, openly licensed document of 100 pages or more with a bibliography. Measure the first build, keystroke to updated page, and memory over 500 edits, in SVG and bitmap mode. Recommend a plan for Biber and MakeIndex.
*Proposed pass mark:* median under 100 ms, 95th percentile under 300 ms, under 1 GB per tab, no crash.

**S3. IME.** Scripted Chinese and Japanese composition in Chromium while remote edits arrive before, inside and after the composed text. Include a small page for trying a real input method by hand.
*Done when:* the report says whether the binding must hold remote edits. You try it with ibus-rime, because scripted input does not fully match a real one.

**S4. LaTeX isolation.** Compare a locked-down container, bubblewrap and gVisor on an ordinary Docker host. Try reading secrets, reaching the network, exhausting memory and disk, and leaving stray processes.
*Done when:* the report recommends one default, lists what it does not stop, and includes the attack files for W6 to reuse.

**S5. typst.ts.** Compare 0.7.0 and 0.8.0-rc4 on incremental speed, output format, package loading, CJK fonts and offline use.
*Done when:* the report recommends one version with measurements.

**Q1. Sample projects.** Small LaTeX and Typst projects: article, multi-file, bibliography, images, CJK, and one per common error, with expected results in a manifest. This machine's TeX Live has no `ctexart`, so the CJK sample must list its packages.
*Done when:* every sample builds, or fails as its manifest says, with a command-line compiler.

> **Decision point 0.** You read the four risk reports (S1 to S4). A failed S2 changes the browser LaTeX plan; a failed S4 changes phase 4.

## Phase 1: core editor

Result: a web page where one person edits a LaTeX or Typst project with live preview.

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| U1 | Colours and app layout | Opus | high | F1 |
| C1 | Project model | Opus | high | F2 |
| C2 | Monaco binding | Opus | xhigh | F2, S1, S3 |
| C3 | Binding stress tests | Astra | high | C2 |
| C4 | Editor package | Opus | high | S1, F2 |
| C5 | Grammar and theme files | Neon | medium | S1 |
| C6 | Engine choice and scheduling | Opus | high | F2 |
| C7 | Typst driver | Opus | high | F2, S5 |
| C8 | Texyon driver | Opus | high | F2, S2 |
| C9 | Preview viewer | Opus | high | U1, F2 |
| C10 | LaTeX log parser | Astra | medium | F2, Q1 |
| C11 | Web app screens | Opus | high | U1, C1, C2, C4, C6, C7, C8, C9 |
| C12 | Licence check and Texyon-free build | Astra | medium | C8 |

**U1. Colours and app layout.** Colour variables for cursors, warnings, and exact and approximate labels. App frame, panels, empty and error states, all with sample data.
*Done when:* contrast passes in light and dark mode, and you have approved the screenshots.

**C1. Project model.** Yjs document, file tree by full path, path validation, binary files by hash, LF conversion, snapshots, folder and zip import and export.
*Done when:* simultaneous renames and moves in several clients always converge, and unsafe or clashing paths are rejected.

**C2. Monaco binding.** Everything in the architecture's Monaco binding section, including checks on remote names and colours.
*Done when:* tests cover each row of that section's table with `monaco-editor` 0.58.0, and the test list in [S3](spikes/S3-ime.md) passes. S3 itself used 0.57.0.

**C3. Binding stress tests.** Written from the architecture, not from C2's code. Random edits, undo and reconnects across several clients in a real browser, with repeatable seeds.
*Done when:* 10,000 random sequences pass and any failure prints a seed that reproduces it. Astra reports binding bugs; Opus fixes them.

**C4. Editor package.** `monaco-editor` and Shiki setup, matching light and dark themes, bracket and comment rules, opening and closing files, error markers, jump to a location. Follow the notes for C4 in [S1](spikes/S1-modern-monaco.md).
*Done when:* it works offline in a production build and in a packaged Electron app. Check Electron first.

**C5. Grammar and theme files.** A script that makes the grammar list from the pinned `tm-grammars`, starting from the 25 files listed in [S1](spikes/S1-modern-monaco.md), checks every licence and writes the notices.
*Done when:* CI fails if a listed grammar is missing, is GPL, or has no licence that we approved.

**C6. Engine choice and scheduling.** Selection order, exact or approximate result, one running and one waiting compile, retry once after a crash, cache keys.
*Done when:* tests with the fake compiler cover every row of the engine and error tables.

**C7. Typst driver.** typst.ts in a worker, with incremental preview, diagnostics, packages, fonts and PDF export. Source jumps moved to L2, because typst.ts does not offer them. Start with the content security policy: try to allow `'unsafe-eval'` for the worker only.

**C8. Texyon driver.** `@texyon/wasm` in its own worker, loaded on demand, with visible pages first, source jumps, command list and PDF export, plus S2's bibliography plan. Follow "For C8" in [S2](spikes/S2-texyon.md): bitmap pages, preparing for typing where the caret rests, and BibTeX in the same worker.

*C7 and C8 are done when:* they pass F2's contract tests and build the matching sample projects.

**C9. Preview viewer.** One viewer for SVG, bitmap, Typst vector and PDF output, with zoom, page virtualisation, a steady scroll position and clicks to source.
*Done when:* editing page 1 of a 100-page document does not move a reader on page 60.

**C10. LaTeX log parser.** Turns latexmk, pdfLaTeX, XeLaTeX, LuaLaTeX and Tectonic logs into diagnostics, including wrapped lines and nested files.
*Done when:* every error sample points at the right file and line.

**C11. Web app screens.** File tree, tabs, editor and preview split, problems panel, engine picker with exact or approximate label. Projects stay in browser storage, as a development aid only.
*Done when:* Playwright creates, edits, previews and exports one project in each language.

**C12. Licence check.** CI builds with and without Texyon and scans packages and output files for GPL or AGPL code.
*Done when:* adding AGPL code to a test package makes CI fail.

> **Decision point 1.** You use it on a real document of your own.

## Phase 2: collaboration

Result: several people edit one project on a server installed with two containers.

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| B1 | Server, database and accounts | Opus | high | C1 |
| B2 | Sync server | Opus | high | B1 |
| B3 | File storage | Neon | medium | none; B1 connects it |
| B4 | Package proxy | Neon | medium | none; B1 connects it |
| B5 | Offline copy and reconnect | Opus | high | B2 |
| B6 | Account, project and sharing screens | Opus | high | B1, C11 |
| B7 | Cursors, presence and connection status | Opus | medium | B5, B6 |
| L2 | Typst language features in the browser | Opus | high | C4, C7 |
| L3 | LaTeX completion in the browser, with the label and citation index | Opus | medium | C1, C4, C8 |
| B8 | Container image and Compose file | Neon | medium | B2, B3, B4 |
| B9 | Multi-user browser tests | Astra | medium | B7, B8 |
| B10 | Self-hosting guide | Neon | low | B8 |

**B1. Server, database and accounts.** Hono, Drizzle schema and migrations, Better Auth with email and OIDC, project roles, API version check.
*Done when:* tests show that each role can do only what it should on every route.

**B2. Sync server.** The protocol of Hocuspocus with permission checks, Postgres storage, and waiting for a client's edits before taking a snapshot.
*Done when:* killing the server mid-edit loses nothing it had acknowledged, and removing someone's access closes their connection.

**B3. File storage.** Disk and S3-compatible adapters, with hash checks and cleanup of unused files. Files are named by their hash, so no path comes from a user. Size limits and permissions are in B1's routes.
*Done when:* both adapters pass one shared test suite.

**B4. Package proxy.** Caches Texyon's bundle (1.93 GB, read in ranges) and Typst packages, from fixed addresses only.
*Done when:* a browser with no other internet access builds a sample that needs an extra package in each language.

**B5. Offline copy and reconnect.** Local copy per server and project, removed at sign-out. It also opens projects on the server.
*Done when:* two clients that edit offline converge after reconnecting.

**B6 and B7. Collaboration screens.** Sign-in, project list, sharing and roles; then cursors, who is online, and offline or syncing status.
*Done when:* Playwright covers inviting someone, changing their role and removing them.

**L1. Label and citation index.** Finds labels, references, citations and included files, and updates as files change. No UI.

After trying phase 1, the user asked for completion, so L1 to L3 come before the rest of phase 2, and L3 includes L1. `LanguageService` in `packages/editor` is what both implement.

**L2. Typst language features.** Connect completion, hover and signatures of Tinymist's web build. We build it ourselves, because the released one contains two crates under the EUPL and the LGPL. See "Tinymist" in [ARCHITECTURE.md](ARCHITECTURE.md). Jumps between source and page, for C7's driver, need more bindings than Tinymist has and stay open.

*Done when:* a new project completes functions, parameters, labels from other files, citations and packages, and someone else's edit never misplaces an insertion.

**L3. LaTeX completion.** Connects L1 and Texyon's command list to Monaco. L1 and L3 are both `packages/language-latex`, with the checked list in `test/complete.test.ts`.

*L1 to L3 are done when:* completions for the sample projects match a checked list.

**B8. Container image and Compose file.** Server and Postgres, health checks, volumes, no root user.
*Done when:* a clean machine goes from download to first sign-in with the documented commands, and data survives an upgrade.

**B9. Multi-user browser tests.** Built. Several browsers, dropped connections and a server restart, run against B8's containers.
Run `bun run test:multi-user` with Docker Compose. The random test prints its seed. Set `UNITEX_MULTI_SEED` to repeat the choices and `UNITEX_MULTI_SECONDS` to change the duration (default 30 seconds).

**B10. Self-hosting guide.** Install, OIDC, S3, backup, restore and upgrade.
*Done when:* another agent follows it from scratch without help.

## Phase 3: desktop

Result: an app that works without an account and uses the compilers on your computer.

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| D1 | Electron shell | Opus | high | C11 |
| D2 | Local project storage | Astra | medium | D1 |
| D3 | Project folder writer | Opus | high | D1 |
| D4 | Command-line compiler runner | Opus | high | C6, C10, D1 |
| D5 | latexmk and Typst presets | Neon | medium | D4 |
| D6 | SyncTeX reader | Opus | medium | F2, Q1 |
| D7 | Desktop screens | Opus | high | D2, D3, D4 |
| D8 | Several servers and sharing | Opus | high | B5, B6, D7 |
| D9 | TexLab and Tinymist | Opus | high | L2, D4 |
| D10 | Installers and release builds | Astra | medium | D7 |

**D1. Electron shell.** Sandboxed pages, typed and validated messages, no internet needed to start. Built: see "Desktop shell" in the architecture.
*Done when:* the web app runs inside it offline, and page code has no direct access to Node.

**D2. Local project storage.** Built, in SQLite. See [Local projects](ARCHITECTURE.md#local-projects).
*Done when:* it passes the shared storage tests and survives being killed mid-write.

**D3. Project folder writer.** One-way writing with conflict detection.
*Done when:* tests on Linux, macOS and Windows show that symlinks, odd names and folders swapped mid-write cannot cause a write outside the project, and outside changes are never overwritten.

**D4. Command-line compiler runner.** Reads toolchain manifests, runs argument lists without a shell, and stops the whole process tree on cancel or timeout.
*Done when:* no project file can change which command runs.

**D5. Presets.** Built: manifests and version detection for latexmk (TeX Live and MiKTeX) and the Typst CLI. Tectonic was left out. See [Custom toolchains](ARCHITECTURE.md#custom-toolchains).
*Done when:* each preset builds the matching sample projects.

**D6. SyncTeX reader.** Jumps in both directions without needing the `synctex` command.
*Done when:* results match `synctex` on the sample projects.

**D7. Desktop screens.** Built: local compilers, toolchain setup, missing-tool help, project folder with the outside-change prompt, shell-escape approval, storage errors, refused links and the sites that open without asking, and the download of TexLab. See [Compilers of the computer](ARCHITECTURE.md#compilers-of-the-computer). Texyon has its consent, but no download, because its source is undecided. Also open: Typst packages and the Chinese, Japanese and Korean font, which the main process has to download.
*Done when:* a project builds with a compiler of the computer, and the main paths of each screen have a test.

**D8. Several servers and sharing.** Built: adding and removing servers, signing in to each with a password or in the browser, one list of all projects, offline copies, clear words for servers that are away, moved or of another version, uploading a local project with saved versions as a separate choice, and folders, compilers and shell escape for projects of servers. See [Servers of the desktop app](ARCHITECTURE.md#servers-of-the-desktop-app). Nothing makes saved versions yet, so their choice shows up only once something does. Untested on macOS and Windows.
*Done when:* a default upload contains none of the text deleted earlier.

**D9. TexLab and Tinymist.** Separate processes connected to Monaco. TexLab is downloaded or already installed, never bundled. Built: see "TexLab on desktop" in the architecture. Tinymist stays a WebAssembly worker, for the reasons under "Tinymist" there.
*Done when:* killing either process does not affect editing.

**D10. Installers.** Built. See [Desktop releases](DESKTOP_RELEASE.md) for the Linux, macOS and Windows installers, checks and signing settings.
*Done when:* each installer passes a start, edit and build test. Signing waits for your certificates.

> **Decision point 2.** After finishing phase 3, you install it on your own server and invite someone.

> **Decision point 3.** You use the installed app offline. The Texyon licence question needs a lawyer's answer before any installer bundles it.

## Phase 4: exact LaTeX on the server

**Skipped for now by the user’s decision on 25 December 2026.** Finish phase 3 before decision point 2.

The planned result is exact pdfLaTeX, XeLaTeX and LuaLaTeX builds for web users.

| ID | Task | Agent | Effort | Needs |
|---|---|---|---|---|
| W1 | Build sandbox | Opus | high | S4, D4 |
| W2 | Job queue and build service | Opus | high | B2, W1 |
| W3 | Pinned TeX Live and Typst images | Neon | medium | W1 |
| W4 | Build cache | Opus | medium | W2 |
| W5 | Server builds in the app | Opus | medium | W2, W3 |
| W6 | Sandbox attack tests | Opus | high | W1, W3 |
| W7 | Worker setup guide | Neon | low | W5, W6 |

**W1. Build sandbox.** The design chosen in S4: no internet, no app secrets, no Docker socket, limits on time, memory, disk and processes.

**W2. Job queue and build service.** Postgres queue, newest request replaces the waiting one, streamed logs, cancel, fair sharing between users.
*Done when:* killing a worker mid-build neither loses nor repeats a finished job.

**W3. Images.** Versioned by TeX Live year and pinned by digest. Neon does not change sandbox settings.

**W4. Build cache.** Finished builds and LaTeX auxiliary files, kept separate per project.
*Done when:* no request can read another project's result, even with a guessed key.

**W5. Server builds in the app.** Server driver, build progress, exact label, final PDF.

**W6. Sandbox attack tests.** A new Opus agent that did not write W1, starting from S4's attack files.
*Done when:* every attack fails, or is listed as a known limit in the guide.

**W7. Worker setup guide.** Adding the worker, choosing limits, and when to use gVisor.

> **Decision point 4.** You review W6's results before any public server turns the worker on.

## Replacing Texyon

Trials and tasks R1 to R12 have [their own plan](RTEX_MIGRATION.md). R1, R2 and R3 have passed. R3b, a trial about memory, almost did: WebKit still needs too much.

## Later

The project history has [its own plan](HISTORY_PLAN.md). Comments and two-way folder sync get one after phase 4. C1 already stores snapshots and leaves room for the comments document.

## How the work runs

- **One task, one checkout, one pull request.** Agents work in separate worktrees and edit only the packages their task names.
- **As many agents at a time as have independent tasks and fit in memory.** This machine has 30 GB, so only one of them runs `bun run verify`, browser tests or Docker, and one more a build or Electron. TeX Live images are large and the disk is 90% full (67 GB left).
- **Interfaces change in one place.** An agent that needs a change to F2's interfaces stops and reports it. Opus makes the change separately.
- **Every brief includes** the task text above, the relevant architecture sections, allowed folders, and an instruction to check current documentation for each library.
- **Review:** a new Neon agent with high effort reviews all Astra and Neon work, and Opus work on C2, B1, B2, B5, D1, D3, D4, W1 and W2. The coordinating thread reviews the rest.
- **Two failed attempts move a task to Opus.**
- **Merging needs** passing CI, the review, and the task's "done when" shown by a test or recorded output.

C2 is the likeliest bottleneck in phase 1: it is the hardest task there, and it waits for F2, S1 and S3. Run S1 and S3 first among the prototypes.
