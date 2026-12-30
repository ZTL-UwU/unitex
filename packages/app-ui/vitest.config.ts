import AxeBuilder from "@axe-core/playwright"
import tailwindcss from "@tailwindcss/vite"
import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"
import type { BrowserCommand } from "vitest/node"

/** What axe finds in the page of the test, as in e2e/accessibility.ts. */
const findProblems: BrowserCommand<[]> = async ({ page }) => {
  const { violations } = await new AxeBuilder({ page })
    // Tests run in a frame.
    .include(["iframe", "body"])
    .disableRules("region")
    .analyze()
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html, any }) =>
      `${id}: ${html.slice(0, 200)} ${any[0]?.message ?? ""}`.trim()
    )
  )
}

declare module "vitest/browser" {
  interface BrowserCommands {
    findProblems: () => Promise<string[]>
  }
}

// The history needs a layout, scrolling and the focus.
export default defineProject({
  plugins: [tailwindcss()],
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.tsx"],
    // The first colours need a WebAssembly file and a grammar.
    expect: { poll: { timeout: 5_000 } },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1366, height: 850 },
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      commands: { findProblems },
    },
  },
})
