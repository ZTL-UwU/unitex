import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"

// The viewer needs a layout, canvases and image bitmaps.
export default defineProject({
  test: {
    include: ["src/**/*.test.ts"],
    // The first PDF starts a worker, which can take longer on a busy computer.
    expect: { poll: { timeout: 10_000 } },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1000, height: 700 },
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
})
