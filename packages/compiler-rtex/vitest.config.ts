import { availableParallelism } from "node:os"
import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"

import { texliveFiles } from "./test/texlive-files.ts"

// The driver needs workers, and the engine a browser's own file system.
export default defineProject({
  plugins: [texliveFiles()],
  // Vite would find it late, and load the tests again.
  optimizeDeps: { include: ["@unitex/rtex-engine/host.mjs", "fflate", "zod"] },
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // A document can take some seconds, and more on a busy computer.
    testTimeout: 120_000,
    // An engine takes a few hundred MB, and most of the time.
    maxConcurrency: 3,
    // Three engines per file. On small runners, competing files can take
    // CPU time away from the tests of real deadlines.
    fileParallelism: availableParallelism() >= 8,
    // After the tests of all others, which would run out of time beside it.
    sequence: { groupOrder: 1 },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
})
