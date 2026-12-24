import { resolve } from "node:path"

import type { Page } from "@playwright/test"
import { build, preview } from "vite"

import { expect, test as base } from "./fixtures.ts"
import { policy } from "./policy.ts"

/**
 * Opens a state of the sample page, such as `main` or `offline`. The page is
 * not in what users get, so this makes a production build of its own for it,
 * and serves it with the content security policy.
 */
export type OpenSample = (state: string) => Promise<Page>

export const test = base.extend<
  { openSample: OpenSample; expectedError: RegExp | null },
  { sampleServer: string }
>({
  sampleServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, { parallelIndex }) => {
      const root = resolve(import.meta.dirname, "../apps/web")
      const outDir = `node_modules/.sample-${parallelIndex}`
      await build({
        root,
        logLevel: "error",
        build: {
          outDir,
          emptyOutDir: true,
          rolldownOptions: { input: resolve(root, "sample.html") },
        },
      })
      const server = await preview({
        root,
        logLevel: "error",
        build: { outDir },
        preview: {
          host: "127.0.0.1",
          port: 4200 + parallelIndex,
          strictPort: true,
          headers: { "content-security-policy": policy },
        },
      })
      await use(server.resolvedUrls!.local[0]!)
      await server.close()
    },
    { scope: "worker" },
  ],
  baseURL: ({ sampleServer }, use) => use(sampleServer),
  /** Any other error in the console fails the test. */
  expectedError: [null, { option: true }],
  openSample: async ({ page, expectedError }, use) => {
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
    expect(errors.filter((error) => !expectedError?.test(error))).toEqual([])
  },
})

export { expect }
