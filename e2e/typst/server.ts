import { resolve } from "node:path"

import { build, preview } from "vite"

import { isTypstWorker, typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import { expect, test as base } from "../fixtures.ts"
import { policy } from "../policy.ts"

/**
 * This page runs the renderer itself, which there loads SVG images from blob:
 * URLs and hangs if it may not. The app's viewer runs it in a worker, and needs
 * no such thing.
 */
const pagePolicy = policy.replace(
  "img-src 'self' data:",
  "img-src 'self' data: blob:"
)

export interface TypstServer {
  url: string
  /** What the worker's script is sent with. */
  workerPolicy: string
  /** The paths of the requests since the server started. */
  requests: string[]
}

/**
 * A production build of the page in apps/web/src/sample/typst, with the app's
 * own Vite settings, served with the policies that B1 and D1 have to send.
 */
export const test = base.extend<
  { pageErrors: string[]; ready: void },
  { typstServer: TypstServer }
>({
  typstServer: [
    // Playwright reads the fixtures a function needs from its first parameter.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, { parallelIndex }) => {
      const root = resolve(import.meta.dirname, "../../apps/web")
      const outDir = `node_modules/.typst-${parallelIndex}`
      await build({
        root,
        logLevel: "error",
        build: {
          outDir,
          emptyOutDir: true,
          reportCompressedSize: false,
          chunkSizeWarningLimit: 5000,
          rolldownOptions: {
            input: resolve(root, "src/sample/typst/index.html"),
          },
        },
      })
      const state: TypstServer = {
        url: "",
        workerPolicy: typstWorkerPolicy,
        requests: [],
      }
      const server = await preview({
        root,
        logLevel: "error",
        build: { outDir },
        preview: {
          host: "127.0.0.1",
          port: 4210 + parallelIndex,
          strictPort: true,
        },
        plugins: [
          {
            name: "policies",
            configurePreviewServer({ middlewares }) {
              middlewares.use((request, response, next) => {
                const { pathname } = new URL(request.url!, "http://localhost")
                state.requests.push(pathname)
                response.setHeader(
                  "content-security-policy",
                  isTypstWorker(pathname) ? state.workerPolicy : pagePolicy
                )
                next()
              })
            },
          },
        ],
      })
      state.url = server.resolvedUrls!.local[0]!
      await use(state)
      await server.close()
    },
    { scope: "worker" },
  ],
  baseURL: ({ typstServer }, use) => use(typstServer.url),
  pageErrors: async ({ page }, use) => {
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    await use(errors)
  },
  ready: [
    async ({ page, pageErrors }, use) => {
      void pageErrors
      await page.goto("/src/sample/typst/index.html")
      await expect(page).toHaveTitle("ready")
      await use()
    },
    { auto: true },
  ],
})

export { expect }
