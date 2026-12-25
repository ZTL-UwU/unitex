import type { Page } from "@playwright/test"
import { preview } from "vite"

import { buildPage, uncompressed, web } from "./build.ts"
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
    async ({}, use, worker) => {
      const { parallelIndex } = worker
      const outDir = await buildPage(worker, "sample", "sample.html")
      const server = await preview({
        root: web,
        logLevel: "error",
        build: { outDir },
        plugins: [uncompressed],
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
