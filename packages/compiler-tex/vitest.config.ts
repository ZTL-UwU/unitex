import { availableParallelism } from "node:os"
import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"

import { texliveFiles } from "./test/texlive-files.ts"

// The driver needs workers, and the engine a browser's own file system.
export default defineProject({
  plugins: [texliveFiles()],
  // Vite would find it late, and load the tests again.
  optimizeDeps: {
    include: [
      "@unitex/tex-engine/luatex.mjs",
      "@unitex/tex-engine/protocol.mjs",
      "@unitex/tex-engine/sources.mjs",
      "fflate",
      "zod",
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    // A document can take some seconds, and more on a busy computer.
    testTimeout: 120_000,
    // An engine takes a few hundred MB, and most of the time.
    maxConcurrency: 3,
    // After the tests of all others, which would run out of time beside it.
    sequence: { groupOrder: 1 },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright(),
      // Three engines per file, with two workers each. More files at a time
      // would take the processor away from the tests of real deadlines. Set
      // here, because VITEST_MAX_WORKERS wins over the same option above.
      instances: [
        { browser: "chromium", maxWorkers: availableParallelism() > 7 ? 2 : 1 },
      ],
    },
  },
})
