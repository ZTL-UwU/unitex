import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server } from "node:net"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"

import {
  _electron,
  test as base,
  expect,
  type ElectronApplication,
  type Page,
} from "@playwright/test"

interface Running {
  app: ElectronApplication
  page: Page
  /** The app's data folder. */
  data: string
}

interface StartOptions {
  /** A folder that comes first in the app's `PATH`. */
  programs?: string
}

/**
 * Starts the last `bun run build` of the desktop app, each time on the same data
 * folder. The app keeps its page from any network. What Chromium asks for by
 * itself goes to a proxy that answers nothing, and then the test fails.
 */
export const test = base.extend<{
  start: (options?: StartOptions) => Promise<Running>
}>({
  // Playwright wants to see which other fixtures it uses.
  start: async ({}, use) => {
    const outside: string[] = []
    const proxy = await listen((request) => outside.push(request))
    const { port } = proxy.address() as AddressInfo
    const data = await mkdtemp(join(tmpdir(), "unitex-desktop-"))
    const running: ElectronApplication[] = []

    await use(async ({ programs } = {}) => {
      const path = [programs, process.env.PATH].filter(Boolean).join(delimiter)
      const app = await _electron.launch({
        env: { ...(process.env as Record<string, string>), PATH: path },
        cwd: resolve(import.meta.dirname, "../../apps/desktop"),
        args: [
          // Opens no window on the desktop of whoever runs this.
          ...(process.platform === "linux"
            ? [
                "--ozone-platform=headless",
                "--ozone-override-screen-size=1366,850",
              ]
            : []),
          `--proxy-server=127.0.0.1:${port}`,
          `--user-data-dir=${data}`,
          ".",
        ],
      })
      running.push(app)
      return { app, page: await app.firstWindow(), data }
    })

    for (const app of running) await app.close().catch(() => {})
    proxy.close()
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
    expect(outside, "requests to a network").toEqual([])
  },
})

export { expect }

function listen(onRequest: (request: string) => void): Promise<Server> {
  const server = createServer((socket) => {
    socket.on("error", () => {})
    socket.once("data", (data) => {
      onRequest(data.toString("latin1").split("\r\n")[0]!)
      socket.destroy()
    })
  })
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => done(server))
  )
}
