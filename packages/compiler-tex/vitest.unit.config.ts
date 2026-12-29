import { defineProject } from "vitest/config"

// The tests without a browser.
export default defineProject({
  test: { name: "@unitex/compiler-tex/unit", include: ["src/**/*.test.ts"] },
})
