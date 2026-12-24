import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { join, resolve } from "node:path"

import {
  isTexyonWorker,
  texyonWorkerPolicy,
} from "@unitex/compiler-texyon/policy"
import { build, preview } from "vite"

import { expect, test as base } from "../fixtures.ts"
import { policy } from "../policy.ts"

const root = resolve(import.meta.dirname, "../..")
const packageFolder = join(root, "packages/compiler-texyon")

/** The page fetches nothing for Texyon, so it needs no `connect-src`. */
const pagePolicy = policy

export interface TexyonServer {
  url: string
  workerPolicy: string
  /** The requests since the test started. */
  requests: { path: string; range: string | undefined }[]
  /** Whether the package bundle can be reached. */
  hasPackages: boolean
}

/** Of the packages that the samples need. */
export const bundlePath = join(packageFolder, "test/packages.ttb")

/**
 * A production build of the page in apps/web/src/sample/texyon, with the app's
 * own Vite settings, served with the policies that B1 and D1 have to send.
 */
export const test = base.extend<
  { pageErrors: string[]; ready: void },
  { texyonServer: TexyonServer }
>({
  texyonServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const web = join(root, "apps/web")
      const outDir = "node_modules/.texyon"
      await build({
        root: web,
        logLevel: "error",
        build: {
          outDir,
          emptyOutDir: true,
          reportCompressedSize: false,
          chunkSizeWarningLimit: 5000,
          rolldownOptions: {
            input: join(web, "src/sample/texyon/index.html"),
          },
        },
      })
      const url = "http://127.0.0.1:4185/"
      const state: TexyonServer = {
        url,
        workerPolicy: texyonWorkerPolicy([`${url}assets/`, `${url}texyon/`]),
        requests: [],
        hasPackages: true,
      }
      const server = await preview({
        root: web,
        logLevel: "error",
        build: { outDir },
        preview: { host: "127.0.0.1", port: 4185, strictPort: true },
        plugins: [
          {
            name: "policies-and-packages",
            configurePreviewServer({ middlewares }) {
              middlewares.use((request, response, next) => {
                const { pathname } = new URL(request.url!, url)
                const { range } = request.headers
                state.requests.push({ path: pathname, range })
                response.setHeader(
                  "content-security-policy",
                  isTexyonWorker(pathname) ? state.workerPolicy : pagePolicy
                )
                if (pathname !== "/texyon/packages.ttb") return next()
                const part = /^bytes=(\d+)-(\d+)$/.exec(range ?? "")
                if (!state.hasPackages || !part) {
                  response.statusCode = 404
                  response.end()
                  return
                }
                const [start, end] = [Number(part[1]), Number(part[2])]
                void stat(bundlePath).then(({ size }) => {
                  response.writeHead(206, {
                    "content-range": `bytes ${start}-${end}/${size}`,
                    "content-length": end - start + 1,
                  })
                  createReadStream(bundlePath, { start, end }).pipe(response)
                })
              })
            },
          },
        ],
      })
      await use(state)
      await server.close()
    },
    { scope: "worker" },
  ],
  baseURL: ({ texyonServer }, use) => use(texyonServer.url),
  pageErrors: async ({ page }, use) => {
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    await use(errors)
  },
  ready: [
    async ({ page, pageErrors, texyonServer }, use) => {
      void pageErrors
      texyonServer.requests.length = 0
      await page.goto("/src/sample/texyon/index.html")
      await expect(page).toHaveTitle("ready")
      await use()
    },
    { auto: true },
  ],
})

export { expect }
