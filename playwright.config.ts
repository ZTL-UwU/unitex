import { defineConfig, devices } from "@playwright/test"

const url = "http://127.0.0.1:4173"

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  // Each worker runs the tests of a file one after another. Several engines at
  // once take much memory, so not more.
  workers: Number(process.env.E2E_WORKERS ?? 2),
  reporter: "list",
  use: { baseURL: url },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  // Serves the existing production build; run `pnpm build` first.
  webServer: {
    command:
      "pnpm --filter @unitex/web preview --host 127.0.0.1 --port 4173 --strictPort",
    url,
  },
})
