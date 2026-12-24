import { resolve } from "node:path"

import type { Page } from "@playwright/test"
import { createServer } from "vite"

import { expect, test as base } from "./fixtures.ts"

/**
 * Opens a state of the sample page, such as `main` or `offline`. The page is
 * not in the production build, so this starts the development server for it.
 */
export type OpenSample = (state: string) => Promise<Page>

export const test = base.extend<
  { openSample: OpenSample },
  { sampleServer: string }
>({
  sampleServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const root = resolve(import.meta.dirname, "../apps/web")
      const server = await createServer({
        root,
        logLevel: "error",
        server: { host: "127.0.0.1", port: 4183, hmr: false },
      })
      await server.listen()
      await use(server.resolvedUrls!.local[0]!)
      await server.close()
    },
    { scope: "worker" },
  ],
  baseURL: ({ sampleServer }, use) => use(sampleServer),
  openSample: async ({ page }, use) => {
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    await use(async (state) => {
      await page.goto(`/sample.html?state=${state}`)
      await expect(page.getByRole("heading").first()).toBeVisible()
      return page
    })
    expect(errors).toEqual([])
  },
})

export { expect }
