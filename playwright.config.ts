import { availableParallelism } from "node:os"

import { defineConfig, devices } from "@playwright/test"

const url = "http://127.0.0.1:4173"

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  // Several engines can be in memory at once, even in a single worker.
  workers: Number(
    process.env.E2E_WORKERS ??
      (process.env.CI ? 2 : Math.min(6, availableParallelism()))
  ),
  // An engine takes a while to load on CI, where two tests share two cores.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  // What a service worker fetches does not go through `page.route`. The tests of
  // working offline have a browser of their own.
  use: { baseURL: url, serviceWorkers: "block" },
  projects: [
    {
      name: "chromium",
      testIgnore: "desktop/**",
      use: devices["Desktop Chrome"],
    },
    // Starts the desktop app itself, and has nothing of `use`.
    { name: "desktop", testMatch: "desktop/*.spec.ts" },
  ],
  // Serves the existing production build; run `bun run build` first.
  webServer: {
    command:
      "bun run --cwd apps/web preview --host 127.0.0.1 --port 4173 --strictPort",
    url,
  },
})
