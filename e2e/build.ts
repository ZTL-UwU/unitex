import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import type { WorkerInfo } from "@playwright/test"
import { build, type Plugin } from "vite"

import { expect } from "./fixtures.ts"

export const web = resolve(import.meta.dirname, "../apps/web")

/** Only the built files are shared. Each worker starts its own server. */
export async function buildPage(
  { project }: WorkerInfo,
  name: string,
  input: string,
  plugins: Plugin[] = []
) {
  // Playwright empties its output directory at the start of each run. Only
  // the worker that creates this directory builds the page.
  await mkdir(project.outputDir, { recursive: true })
  const dir = join(project.outputDir, name)
  const outDir = join(dir, "dist")
  const ready = join(dir, "ready")
  if (await mkdir(dir, { recursive: true })) {
    await build({
      root: web,
      logLevel: "error",
      plugins,
      build: {
        outDir,
        reportCompressedSize: false,
        rolldownOptions: { input: resolve(web, input) },
      },
    })
    await writeFile(ready, "")
  } else {
    await expect
      .poll(() => existsSync(ready), {
        message: `build ${name}`,
        // As long as a fixture may take. A build is slow when CI is busy.
        timeout: 60_000,
      })
      .toBe(true)
  }
  return outDir
}

/** Vite gzips even 30 MB of WebAssembly anew for every request over loopback. */
export const uncompressed: Plugin = {
  name: "uncompressed",
  configurePreviewServer({ middlewares }) {
    middlewares.use((request, _response, next) => {
      delete request.headers["accept-encoding"]
      next()
    })
  },
}
