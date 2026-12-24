import { defineConfig, devices } from "@playwright/test"

const url = "http://127.0.0.1:4173"

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  workers: 1,
  reporter: "list",
  use: { baseURL: url, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  // Serves the existing production build; run `pnpm build` first.
  webServer: {
    command:
      "pnpm --filter @unitex/web preview --host 127.0.0.1 --port 4173 --strictPort",
    url,
  },
})
