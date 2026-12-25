import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"

// IndexedDB, Web Locks and channels between windows need a real browser.
export default defineProject({
  // All that the tests load, because Vite reloads them when it finds more.
  optimizeDeps: {
    entries: [
      "test/*.test.ts",
      "../editor/src/*.ts",
      "../language-typst/src/*.ts",
    ],
    include: [
      "yjs",
      "fflate",
      "zod",
      "react",
      "react-dom/client",
      "@hocuspocus/provider",
      "lib0/decoding",
      "lib0/encoding",
    ],
  },
  // Vite would also look into what is replaced by a mock.
  server: { preTransformRequests: false },
  test: {
    include: ["test/*.test.ts"],
    env: { UNITEX_SYNC_ROUNDS: process.env["UNITEX_SYNC_ROUNDS"] ?? "" },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
})
