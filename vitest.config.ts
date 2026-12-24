import { defineConfig } from "vitest/config"

// Each package is its own project, named after its package.json. A package that
// needs special setup, such as browser mode, adds its own vitest.config.ts.
export default defineConfig({
  test: {
    projects: [
      "apps/*",
      "packages/*",
      // Those of its tests that need no browser.
      "packages/monaco-yjs/vitest.unit.config.ts",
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
