import { availableParallelism } from "node:os"
import { defineConfig } from "vitest/config"

// The Node and browser pools each get this many workers. Starting a PGlite
// database or a compiler in every one at once can exhaust memory. Project
// config files do not inherit maxWorkers from this file. The variable would win
// over the options of the command line, so those turn it off.
if (
  availableParallelism() > 7 &&
  !process.argv.some((arg) => /^--(max-?workers|(no-)?file-?p)/i.test(arg))
)
  process.env.VITEST_MAX_WORKERS ??= "6"

// Each package is its own project, named after its package.json. A package that
// needs special setup, such as browser mode, adds its own vitest.config.ts.
export default defineConfig({
  test: {
    projects: [
      "apps/*",
      // The server runs only with Bun, and so do its tests: `test:server`.
      ...(process.versions.bun ? [] : ["!apps/server"]),
      "packages/*",
      // Those of their tests that need no browser.
      "packages/monaco-yjs/vitest.unit.config.ts",
      "packages/compiler-tex/vitest.unit.config.ts",
      {
        test: {
          name: "tooling",
          include: ["tooling/**/*.test.ts"],
          testTimeout: 30_000,
        },
      },
    ],
  },
})
