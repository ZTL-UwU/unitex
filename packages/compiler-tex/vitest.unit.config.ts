import { defineProject } from "vitest/config"

// The tests without a browser.
export default defineProject({
  test: {
    name: "@unitex/compiler-tex/unit",
    include: ["src/**/*.test.ts"],
    // Some compare all of the memory many times, slowly on a busy computer.
    testTimeout: 30_000,
  },
})
