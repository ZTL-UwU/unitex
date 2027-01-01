# unitex

Realtime collaborative LaTeX and Typst editor: a web app and an Electron app from one codebase. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the tasks, and [docs/DESIGN.md](docs/DESIGN.md) before you change how something looks.

## Commands

Needs the Bun version from `packageManager` in `package.json` and the Node version from `.node-version`. Bun installs packages, checks types, lints and formats, all set up in `bunfig.toml`. Node runs the rest: Vite, Playwright, and Vitest, whose browser mode `bun test` does not have. The server runs only with Bun, also in development and in its tests.

| Command                                     | Does                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `bun install`                               | Install                                                                 |
| `bun run build`                             | Build everything into each `dist/`                                      |
| `bun run verify`                            | Run all local checks, unit tests, builds, licences and end-to-end tests |
| `bun run verify:changed`                    | As above, selecting affected unit and e2e tests since `origin/main`     |
| `bun fmt`                                   | Fix formatting                                                          |
| `bun lint --fix`                            | Lint, and fix what can be fixed                                         |
| `bun run check`                             | Types of every package. `bun check` in a package checks only that one   |
| `bun run test --project @unitex/ui`         | Unit tests of one package                                               |
| `bun run test:server`                       | Unit tests of the server, with Bun. `bun run test` leaves them out      |
| `bun run test:e2e`                          | Playwright against the last `bun run build`; downloads Chromium once    |
| `bun run test:multi-user`                   | Browser tests against isolated Docker Compose containers                |
| `bun run licences`                          | Check production dependencies and the last shell builds                 |
| `bun run licences:off`                      | Build and check the web app without either LaTeX engine                 |
| `bun run --filter @unitex/web dev`          | Web app with live reload                                                |
| `bun run --filter @unitex/app-ui sample`    | Screens of the history with sample data                                 |
| `bun run --filter @unitex/desktop dev`      | Desktop app with live reload                                            |
| `bun run --filter @unitex/desktop start`    | Desktop app from the last `bun run build`                               |
| `bun run --filter @unitex/server dev`       | Server, with its settings from `apps/server/.env`                       |
| `bun run --filter @unitex/server migration` | Write the migration after a change to `schema.ts`                       |

`bun test` and `bun build` are Bun's own commands, not our scripts. Always write `bun run test` and `bun run build`.

`bun run verify:changed` includes uncommitted and untracked files. Fetch
`origin/main` first. Run `node tooling/test-plan.ts` to see the selection.
A workspace change includes every dependent, including through dev dependencies.
Docs alone need only the common checks and tooling tests. A manifest, root file,
CI, tooling, unknown path or missing base runs the full suite. CI also runs
affected Docker and cross-platform tests, and runs everything on main.

## Layout

Packages are named `@unitex/<folder>`.

```
apps/web              browser shell
apps/desktop          Electron shell
apps/server           API, collaboration and static files
apps/compile-worker   sandboxed LaTeX and Typst builds
packages/ui               shadcn components and theme, no app logic
packages/app-ui           screens shared by both shells, built from ui
packages/editor           Monaco setup and language features
packages/language-latex   completes, explains and formats LaTeX and BibTeX
packages/server-api       routes, roles and client of the server's API
packages/monaco-yjs       Yjs binding for Monaco
packages/project-folder   writes a project into a folder on disk, only for Node
packages/project-model    project format, file tree, storage interface
packages/history          compares moments of a project and brings text back
packages/compiler-api     interfaces, engine selection, scheduling
packages/compiler-typst   typst.ts driver
packages/compiler-rtex    driver for realtime-tex, which runs LuaLaTeX
packages/compiler-tex     driver for our own TeX engine, which runs LuaLaTeX
packages/compiler-texyon  Texyon driver
packages/compiler-node    runs command-line compilers and language servers
packages/language-typst   completes, explains and formats Typst, with Tinymist
packages/preview          page viewer for every output format
packages/workspace        connects storage, editor, compilers and preview
e2e                       Playwright tests
tooling                   lint rules, licence checks and notices for both apps
tooling/rtex              builds the engine of compiler-rtex, released as a package
tooling/tex-engine        builds our own TeX engine, needs nothing of tooling/rtex
```

## Conventions

- **Commits and pull request titles** follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `feat(editor): complete citations`. Types are `feat`, `fix`, `refactor`, `test`, `docs`, `build`, `ci` and `chore`. The scope is a package without `@unitex/`, or an area such as `spikes`, and may be left out. Write the subject as an order, without a capital or a full stop, in at most 72 characters. The title of a pull request becomes the commit on `main`.
- **Packages export TypeScript source.** Apps bundle it with Vite. A package's own `build` only checks that it bundles; nothing reads its `dist/`.
- **Dependencies:** `bun add --filter @unitex/<package> --catalog <name>`. The exact version goes into `catalog` in the root `package.json`, and the package refers to it as `catalog:`. Never write `^` or `~`. Tools used everywhere (Vite, Vitest, Playwright) are installed at the root only. Install scripts of packages never run.
- **TypeScript:** extend `tsconfig.browser.json` for browser code, or `tsconfig.base.json` otherwise, which has no DOM or Node types. Relative imports include the extension: `./file.ts`.
- **Unit tests** sit beside the code as `*.test.ts`, or in the package's `test/`. A package that needs a real browser adds its own `vitest.config.ts`.
- **Server tests** use PGlite, a Postgres inside the test process. Set `UNITEX_TEST_DATABASE_URL` to run them on a real server, as CI does. Only that shows races. `bun run test:server` runs them.
- **Tests of `packages/project-folder`** also run on Windows and macOS, for pull requests that change it. Set `UNITEX_FOLDER_RACE_SECONDS` and `UNITEX_FOLDER_SEEDS` for longer races and more random runs.
- **Server routes** are declared in `packages/server-api/src/routes.ts`, each with who may call it. `apps/server/test/permissions.test.ts` needs a line for every route.
- **End-to-end tests** import `test` from `e2e/fixtures.ts`, which fails a test on any request to another origin. Those in `e2e/desktop` start the desktop app instead, with `test` from `e2e/desktop/desktop.ts`. They open no window on Linux.
- **Messages between the desktop page and its main process** are declared in `apps/desktop/src/messages.ts`.
- **shadcn components:** `bunx shadcn@4.24.1 add <name> -c apps/web`. They go into `packages/ui`. Move the versions it adds into the catalog. Then run `bun lint --fix && bun fmt`.

## Package boundaries

`bun lint` enforces these through `tooling/eslint/boundaries.js`, and `bun run test` proves that violations fail. Don't disable them.

- Only `packages/editor` imports `monaco-editor`. Tests in `packages/monaco-yjs` may too; its runtime code may not, not even types.
- Only `packages/compiler-texyon` refers to `@texyon/wasm`, because its engine is AGPL.
- Only `apps/web/src/load-texyon.ts` loads `@unitex/compiler-texyon`, with a dynamic `import()`. Everything else uses the types in `@unitex/compiler-api`. Whoever serves its scripts may import `@unitex/compiler-texyon/policy`.
- The same for `@unitex/rtex-engine`, which is GPL: only `packages/compiler-rtex` refers to it, and only `apps/web/src/load-rtex.ts` loads that package. Its `/policy` and `/storage` are free of the engine, and anyone may import them except `packages/compiler-tex`.
- The same for `@unitex/tex-engine`, which is GPL: only `packages/compiler-tex` refers to it, and only `apps/web/src/load-tex.ts` loads that package, with a dynamic `import()`. Its `/policy` and `/storage` are free of the engine, and anyone may import them except `packages/compiler-rtex`. `packages/compiler-tex` and `packages/compiler-rtex` may not import each other or refer to each other's engine.
- Only apps import `packages/workspace`. `packages/app-ui` gets plain values and callbacks, and does no storing, fetching or compiling.
- `packages/ui` imports no other workspace package and does no fetching, storage or worker setup.
- Apps don't import each other. What the web and desktop apps need of the server is in `packages/server-api`.
- Packages don't import apps, and nothing imports another package by relative path.

## Working rules

- **Only Opus agents edit UI:** `packages/ui`, `packages/app-ui`, `packages/preview`, page code in `apps/web` and `apps/desktop`, editor themes, and all text users see. If another agent's task needs a UI change, stop and report it.
- **Shared interfaces change in one place.** If you need a change to the types in `packages/project-model` or `packages/compiler-api`, stop and report it instead of making it.
- **One task, one worktree, one pull request.** Edit only the packages your task names, plus the root `package.json` and `bun.lock` when you add a dependency.
- **Check each library's current documentation.** Don't rely on memory for APIs or versions.
- **Lockfile conflict:** rebase, take the base branch's `bun.lock`, run `bun install`, and commit the result. Never merge it by hand.
- **No secrets in the repository,** including in tests and examples.
- **Memory is limited.** Only one agent at a time runs `bun run verify`, browser tests or Docker, and one more a build or Electron. Your task names the lock files. Stop dev servers when you finish.
- **Done** means the affected checks pass here (`bun run verify:changed`), CI passes, and the task's "done when" is shown by a test or recorded output.
