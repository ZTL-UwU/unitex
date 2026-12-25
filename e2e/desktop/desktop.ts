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
}

interface StartOptions {
  /** A folder that comes first in the app's `PATH`. */
  programs?: string
}

/**
 * Starts the last `bun run build` of the desktop app, each time on the same data
 * folder, which is `data`. The app keeps its page from any network. What
 * Chromium asks for by itself goes to a proxy that answers nothing, and then the
 * test fails.
 */
export const test = base.extend<{
  /** The app's data folder. */
  data: string
  start: (options?: StartOptions) => Promise<Running>
}>({
  // Playwright wants to see which other fixtures it uses.
  data: async ({}, use) => {
    const data = await mkdtemp(join(tmpdir(), "unitex-desktop-"))
    await use(data)
    await rm(data, { recursive: true, force: true, maxRetries: 5 })
  },
  start: async ({ data }, use) => {
    const outside: string[] = []
    const proxy = await listen((request) => outside.push(request))
    const { port } = proxy.address() as AddressInfo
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
      return { app, page: await app.firstWindow() }
    })

    for (const app of running) await app.close().catch(() => {})
    proxy.close()
    expect(outside, "requests to a network").toEqual([])
  },
})

export { expect }

/** In place of the system's dialogs, which a test cannot click. */
export function answerDialogs(
  app: ElectronApplication,
  answers: {
    /** Presses the button with this name, or else the first one. */
    button?: string
    folder?: string
    /** How long the person takes, in which more questions can come. */
    afterMs?: number
  }
) {
  return app.evaluate(({ dialog }, { button, folder, afterMs }) => {
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const question = args.at(-1) as { message: string; buttons: string[] }
      ;((globalThis as { asked?: string[] }).asked ??= []).push(
        question.message
      )
      if (afterMs) await new Promise((done) => setTimeout(done, afterMs))
      const response = Math.max(0, question.buttons.indexOf(button ?? ""))
      return { response, checkboxChecked: false }
    }) as typeof dialog.showMessageBox
    dialog.showOpenDialog = (async () => ({
      canceled: !folder,
      filePaths: folder ? [folder] : [],
    })) as typeof dialog.showOpenDialog
  }, answers)
}
/** What the app asked in dialogs since `answerDialogs`. */
export const askedIn = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? [])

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
