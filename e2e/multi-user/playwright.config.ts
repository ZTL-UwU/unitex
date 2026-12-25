import { defineConfig } from "@playwright/test"

export default defineConfig({
  testMatch: "**/*.multi.ts",
  outputDir: "../../test-results/multi-user",
  forbidOnly: !!process.env.CI,
  workers: 2,
  timeout: 100_000,
  expect: { timeout: 15_000 },
  reporter: "list",
  use: {
    baseURL: process.env.UNITEX_URL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "shared", testMatch: "shared.multi.ts", fullyParallel: true },
    {
      name: "exclusive",
      testIgnore: "shared.multi.ts",
      workers: 1,
      dependencies: ["shared"],
    },
  ],
})
