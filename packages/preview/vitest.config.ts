import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"

// The viewer needs a layout, canvases and image bitmaps.
export default defineProject({
  test: {
    include: ["src/**/*.test.ts"],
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
