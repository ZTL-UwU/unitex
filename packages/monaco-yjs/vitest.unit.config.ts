import { defineProject } from "vitest/config"

// The tests without a browser.
export default defineProject({
  test: { name: "@unitex/monaco-yjs/unit", include: ["test/*.unit.test.ts"] },
})
