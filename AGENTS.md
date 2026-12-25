# unitex

Realtime collaborative LaTeX and Typst editor: a web app and an Electron app from one codebase. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design, [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the tasks, and [docs/DESIGN.md](docs/DESIGN.md) before you change how something looks.

## Commands

Needs the Node version in `.node-version` and pnpm. pnpm switches itself to the version in `package.json`.

| Command                                  | Does                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `pnpm install`                           | Install                                                                    |
| `pnpm build`                             | Build everything into each `dist/`                                         |
| `pnpm run licences`                      | Check production dependencies and the last shell builds                    |
| `pnpm licences:off`                      | Build and check the web app without Texyon                                 |
| `pnpm check`                             | Everything CI runs: format, lint, types, unit tests, builds, licences, e2e |
| `pnpm dev --filter @unitex/web`          | Web app with live reload                                                   |
| `pnpm format`                            | Fix formatting                                                             |
| `pnpm test --project @unitex/ui`         | Unit tests of one package                                                  |
| `pnpm dev --filter @unitex/server`       | Server, with its settings from `apps/server/.env`                          |
| `pnpm --filter @unitex/server migration` | Write the migration after a change to `schema.ts`                          |
| `pnpm test:e2e`                          | Playwright against the last `pnpm build`; downloads Chromium once          |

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
packages/language-latex   completes and explains LaTeX and BibTeX
packages/server-api       routes, roles and client of the server's API
packages/monaco-yjs       Yjs binding for Monaco
packages/project-model    project format, file tree, storage interface
packages/compiler-api     interfaces, engine selection, scheduling
packages/compiler-typst   typst.ts driver
packages/compiler-texyon  Texyon driver
packages/compiler-node    runs command-line compilers
packages/language-typst   completes and explains Typst, with Tinymist
packages/preview          page viewer for every output format
packages/workspace        connects storage, editor, compilers and preview
e2e                       Playwright tests
tooling                   lint rules and tests of the repository itself
```

## Conventions

- **Packages export TypeScript source.** Apps bundle it with Vite. A package's own `build` only checks that it bundles; nothing reads its `dist/`.
- **Dependencies:** `pnpm add --filter @unitex/<package> <name>`. The exact version goes into `catalog` in `pnpm-workspace.yaml`, and the package refers to it as `catalog:`. Never write `^` or `~`. Tools used everywhere (TypeScript, Vite, Vitest, ESLint) are installed at the root only.
- **TypeScript:** extend `tsconfig.browser.json` for browser code, or `tsconfig.base.json` otherwise, which has no DOM or Node types. Relative imports include the extension: `./file.ts`.
- **Unit tests** sit beside the code as `*.test.ts`, or in the package's `test/`. A package that needs a real browser adds its own `vitest.config.ts`.
- **Server tests** use PGlite, a Postgres inside the test process. Set `UNITEX_TEST_DATABASE_URL` to run them on a real server, as CI does. Only that shows races.
- **Server routes** are declared in `packages/server-api/src/routes.ts`, each with who may call it. `apps/server/test/permissions.test.ts` needs a line for every route.
- **End-to-end tests** import `test` from `e2e/fixtures.ts`, which fails a test on any request to another origin.
- **shadcn components:** `pnpm dlx shadcn@4.24.1 add <name> -c apps/web`. They go into `packages/ui`. Then run `pnpm lint --fix && pnpm format`.

## Package boundaries

`pnpm lint` enforces these through `tooling/eslint/boundaries.js`, and `pnpm test` proves that violations fail. Don't disable them.

- Only `packages/editor` imports `monaco-editor`. Tests in `packages/monaco-yjs` may too; its runtime code may not, not even types.
- Only `packages/compiler-texyon` refers to `@texyon/wasm`, because its engine is AGPL.
- Only `apps/web/src/load-texyon.ts` loads `@unitex/compiler-texyon`, with a dynamic `import()`. Everything else uses the types in `@unitex/compiler-api`. Whoever serves its scripts may import `@unitex/compiler-texyon/policy`.
- Only apps import `packages/workspace`. `packages/app-ui` gets plain values and callbacks, and does no storing, fetching or compiling.
- `packages/ui` imports no other workspace package and does no fetching, storage or worker setup.
- Apps don't import each other. What the web and desktop apps need of the server is in `packages/server-api`.
- Packages don't import apps, and nothing imports another package by relative path.

## Working rules

- **Only Opus agents edit UI:** `packages/ui`, `packages/app-ui`, `packages/preview`, page code in `apps/web` and `apps/desktop`, editor themes, and all text users see. If another agent's task needs a UI change, stop and report it.
- **Shared interfaces change in one place.** If you need a change to the types in `packages/project-model` or `packages/compiler-api`, stop and report it instead of making it.
- **One task, one worktree, one pull request.** Edit only the packages your task names, plus `pnpm-workspace.yaml` and `pnpm-lock.yaml` when you add a dependency.
- **Check each library's current documentation.** Don't rely on memory for APIs or versions.
- **Lockfile conflict:** rebase, take the base branch's `pnpm-lock.yaml`, run `pnpm install`, and commit the result. Never merge it by hand.
- **No secrets in the repository,** including in tests and examples.
- **Memory is limited.** Only one agent at a time runs `pnpm check`, browser tests or Docker, and one more a build or Electron. Your task names the lock files. Stop dev servers when you finish.
- **Done** means `pnpm check` passes and the task's "done when" is shown by a test or recorded output.
