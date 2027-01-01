import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { Page } from "@playwright/test"
import { preview, type Plugin } from "vite"

import { buildPage, uncompressed, web } from "../build.ts"
import { expect, test as base } from "../fixtures.ts"
import { playPackageSites } from "../package-sites.ts"

/**
 * The app as users get it, but with the fake driver for LaTeX unless a test asks
 * for the real one.
 */
const fakeLatex: Plugin = {
  name: "fake-latex",
  enforce: "pre",
  resolveId: (source, importer) =>
    source === "./engines.ts" && importer?.endsWith("/src/project-page.tsx")
      ? resolve(web, "src/sample/engines.ts")
      : null,
}

export interface AppServer {
  url: string
}

/** The files of TeX Live that the engines and a new article need. */
const texliveFolders = [
  "compiler-rtex/test/texlive",
  "compiler-tex/test/texlive",
  "../e2e/app/article-fonts",
].map((folder) => resolve(web, "../../packages", folder))

export const test = base.extend<
  { errors: string[]; allowedErrors: RegExp[]; packageRequests: string[] },
  { appServer: AppServer }
>({
  appServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    async ({}, use, worker) => {
      const { parallelIndex } = worker
      const outDir = await buildPage(worker, "app", "index.html", [fakeLatex])
      const cacheDir = await mkdtemp(join(tmpdir(), "unitex-engines-"))
      // Read by apps/web/vite/engine-files.ts.
      if (!process.env.UNITEX_TEXLIVE_FOLDER) {
        const folder = join(cacheDir, "texlive")
        for (const part of texliveFolders)
          await cp(part, folder, { recursive: true })
        process.env.UNITEX_TEXLIVE_FOLDER = folder
      }
      const server = await preview({
        root: web,
        logLevel: "error",
        build: { outDir },
        plugins: [uncompressed],
        preview: {
          host: "127.0.0.1",
          port: 4190 + parallelIndex,
          strictPort: true,
        },
      })
      await use({ url: server.resolvedUrls!.local[0]! })
      await server.close()
      await rm(cacheDir, { recursive: true })
    },
    { scope: "worker" },
  ],
  baseURL: ({ appServer }, use) => use(appServer.url),
  /** What the engines asked other sites for. */
  packageRequests: [
    async ({ context, sameOriginOnly: _ }, use) =>
      use(await playPackageSites(context)),
    { auto: true },
  ],
  /** Errors in the console that the test brings about. */
  allowedErrors: [[], { option: true }],
  errors: [
    async ({ context, allowedErrors }, use) => {
      const errors: string[] = []
      const watch = (page: Page) => {
        page.on("pageerror", (error) => errors.push(error.message))
        page.on("console", (message) => {
          if (message.type() === "error") errors.push(message.text())
        })
      }
      context.on("page", watch)
      await use(errors)
      const isAllowed = (error: string) =>
        allowedErrors.some((pattern) => pattern.test(error))
      expect(errors.filter((error) => !isAllowed(error))).toEqual([])
    },
    { auto: true },
  ],
})

export { expect }
