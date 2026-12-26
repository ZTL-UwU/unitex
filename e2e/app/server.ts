import { createServer, type Server } from "node:http"
import { cp, mkdtemp, readFile, rm } from "node:fs/promises"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import type { Page } from "@playwright/test"
import { preview, type Plugin } from "vite"

import { buildPage, uncompressed, web } from "../build.ts"
import { expect, test as base } from "../fixtures.ts"
import { packageOf } from "../typst/archives.ts"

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
  /** Paths that the package registry was asked for. */
  registryRequests: string[]
}

/** The packages of TeX Live that the tests need, in one file. */
const texlive = resolve(web, "../../packages/compiler-texyon/test/packages.ttb")
/** Those that realtime-tex needs. */
const texliveFolder = resolve(web, "../../packages/compiler-rtex/test/texlive")

/**
 * Serves one package of Typst's and some of TeX Live's, and answers everything
 * else as the real servers do.
 */
async function startRegistry(requests: string[]): Promise<Server> {
  const greet = packageOf(
    "greet",
    "1.2.3",
    "#let greet(name) = [Welcome, #name!]"
  )
  const bundle = await readFile(texlive)
  const server = createServer((request, response) => {
    requests.push(request.url!)
    if (request.url === "/greet-1.2.3.tar.gz") return response.end(greet)
    if (request.url === "/moved-1.0.0.tar.gz") {
      response.writeHead(302, { location: "/greet-1.2.3.tar.gz" })
      return response.end()
    }
    if (request.url === "/large-1.0.0.tar.gz") {
      response.write(Buffer.alloc(33 * 2 ** 20))
      return response.end()
    }
    const part = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "")
    if (request.url === "/texlive2026.ttb" && part) {
      const [first, last] = [Number(part[1]), Number(part[2])]
      response.writeHead(206)
      return response.end(bundle.subarray(first, last + 1))
    }
    response.statusCode = 404
    return response.end()
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return server
}

export const test = base.extend<
  { errors: string[]; allowedErrors: RegExp[] },
  { appServer: AppServer }
>({
  appServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    async ({}, use, worker) => {
      const { parallelIndex } = worker
      const outDir = await buildPage(worker, "app", "index.html", [fakeLatex])
      const registryRequests: string[] = []
      const registry = await startRegistry(registryRequests)
      const { port } = registry.address() as AddressInfo
      const cacheDir = await mkdtemp(join(tmpdir(), "unitex-engines-"))
      // Read by apps/web/vite/engine-files.ts.
      process.env.UNITEX_TYPST_REGISTRY = `http://127.0.0.1:${port}`
      process.env.UNITEX_TEXYON_PACKAGES = `http://127.0.0.1:${port}`
      process.env.UNITEX_ENGINE_CACHE = cacheDir
      if (!process.env.UNITEX_TEXLIVE_FOLDER) {
        const folder = join(cacheDir, "texlive")
        await cp(texliveFolder, folder, { recursive: true })
        await cp(join(import.meta.dirname, "article-fonts"), folder, {
          recursive: true,
        })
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
      await use({ url: server.resolvedUrls!.local[0]!, registryRequests })
      await server.close()
      registry.close()
      await rm(cacheDir, { recursive: true })
    },
    { scope: "worker" },
  ],
  baseURL: ({ appServer }, use) => use(appServer.url),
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
