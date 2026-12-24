import { playwright } from "@vitest/browser-playwright"
import { defineProject } from "vitest/config"
import type { BrowserCommand } from "vitest/node"

/** Brings another tab to the front, as if the user had switched to it. */
const showOtherTab: BrowserCommand<[]> = async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  // Playwright pretends that every page has the focus.
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false })
  const other = await context.newPage()
  await other.bringToFront()
  await page.waitForTimeout(200)
  await other.close()
  await page.bringToFront()
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await cdp.detach()
}

// Tests with a real Monaco, in a real browser. Those of the position arithmetic
// need neither, see vitest.unit.config.ts.
export default defineProject({
  optimizeDeps: {
    include: [
      "monaco-editor",
      "monaco-editor/editor/editor.worker",
      "yjs",
      "y-protocols/awareness",
      "zod",
    ],
  },
  test: {
    include: ["test/*.test.ts"],
    exclude: ["test/*.unit.test.ts"],
    env: {
      SEED: process.env.SEED ?? "",
      SEQUENCES: process.env.SEQUENCES ?? "",
    },
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      viewport: { width: 1000, height: 700 },
      // CHANNEL=chromium takes the full browser and not the headless shell,
      // which has no tabs. It has to be installed.
      provider: playwright({
        launchOptions: { channel: process.env.CHANNEL },
      }),
      // ENGINE=firefox runs what needs no CDP.
      instances: [
        { browser: (process.env.ENGINE ?? "chromium") as "chromium" },
      ],
      commands: { showOtherTab },
    },
  },
})
