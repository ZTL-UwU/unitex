import { randomBytes, randomUUID } from "node:crypto"
import type {
  Browser,
  BrowserContext,
  Page,
  WebSocketRoute,
} from "@playwright/test"
import {
  createProject,
  download,
  file,
  lines,
  replaceAll,
  unzip,
  waitForEditor,
} from "../app/app.ts"
import { test as base, expect } from "../fixtures.ts"
import { fromMenu } from "../menus.ts"

const origin = process.env.UNITEX_URL!
export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name })
const main = "main.typ"
type Files = Record<string, Buffer>

async function contents(page: Page): Promise<Files> {
  const zip = await download(page, () =>
    fromMenu(page, "File", "Download project")
  )
  return Object.fromEntries(
    Object.entries(unzip(zip.content)).map(([key, value]) => [
      key,
      Buffer.from(value),
    ])
  )
}

export class Writer {
  readonly name: string
  readonly page: Page
  private socket?: WebSocketRoute
  private offline = false
  constructor(page: Page, name: string) {
    this.page = page
    this.name = name
  }

  async call<T>(method: string, path: string, data?: object) {
    const response = await this.page.request.fetch(origin + "/api/v1" + path, {
      method,
      data,
      headers: { origin },
    })
    expect(response.status(), method + " " + path).toBeLessThan(300)
    return (
      response.status() === 204
        ? null
        : JSON.parse((await response.text()) || "null")
    ) as T
  }

  async open(id: string) {
    await this.page.goto("/server/projects/" + id)
    await waitForEditor(this.page)
  }

  async connect() {
    await this.page.routeWebSocket(
      (url) =>
        url.host === new URL(origin).host && url.pathname.endsWith("/sync"),
      (socket) => {
        if (this.offline) return socket.close()
        this.socket = socket
        socket.connectToServer()
        return undefined
      }
    )
  }

  async disconnect() {
    this.offline = true
    await this.socket?.close()
    await this.page.context().setOffline(true)
    await expect(button(this.page, "Offline")).toBeVisible()
  }
  async reconnect() {
    this.offline = false
    await this.page.context().setOffline(false)
  }

  async insert(word: string) {
    await lines(this.page).click()
    await this.page.keyboard.press("Control+Home")
    // One insertion, so two people at the same caret cannot split a word.
    await this.page.keyboard.insertText(word + " ")
  }

  async move(name: string, path: string) {
    await file(this.page, name).press("F2")
    const dialog = this.page.getByRole("dialog", { name: "Rename or move" })
    await dialog.getByRole("textbox", { name: "Path" }).fill(path)
    await dialog.getByRole("button", { name: "Save" }).click()
    await expect(dialog).toBeHidden()
  }
}

export class Team {
  readonly writers: Writer[] = []
  readonly browser: Browser
  readonly reader: BrowserContext
  readonly outside: string[] = []
  readonly words: string[] = []
  id = ""
  initial: Files = {}
  constructor(browser: Browser, reader: BrowserContext) {
    this.browser = browser
    this.reader = reader
  }

  async arrive(name: string) {
    // Each account has its own address behind the test proxy for sign-up limits.
    const address = "198.18." + randomBytes(2).join(".")
    const context = await this.browser.newContext({
      baseURL: origin,
      extraHTTPHeaders: { "x-forwarded-for": address },
    })
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && url.origin !== origin,
      (route) => {
        this.outside.push(route.request().url())
        return route.abort()
      }
    )
    await context.routeWebSocket(
      (url) => url.host !== new URL(origin).host,
      (socket) => {
        this.outside.push(socket.url())
        return socket.close()
      }
    )
    const writer = new Writer(await context.newPage(), name)
    this.writers.push(writer)
    await writer.connect()
    await writer.call("POST", "/sign-up", {
      name,
      email: randomUUID() + "@example.com",
      password: randomUUID(),
    })
    return writer
  }

  async invite(owner: Writer, guest: Writer) {
    const { token } = await owner.call<{ token: string }>(
      "POST",
      "/projects/" + this.id + "/invitations",
      { role: "editor", days: 1 }
    )
    await guest.call("POST", "/invitations/accept", { token })
    await guest.open(this.id)
    await expect(lines(guest.page)).toContainText("Start")
  }

  async start() {
    const [a, b, c] = await Promise.all([
      this.arrive("Ada"),
      this.arrive("Bo"),
      this.arrive("Cy"),
    ])
    await this.reader.addCookies(await a.page.context().cookies())
    await createProject(a.page, "Together", "Typst")
    await waitForEditor(a.page)
    await replaceAll(a.page, "Start")
    this.id = new URL(a.page.url()).pathname.split("/").at(-1)!
    await Promise.all([this.invite(a, b), this.invite(a, c)])
    this.initial = await contents(a.page)
    expect(this.initial[main]?.toString()).toBe("Start")
    return [a, b, c] as const
  }

  async write(writer: Writer) {
    const word = "w" + this.words.length + "x"
    this.words.push(word)
    await writer.insert(word)
    return word
  }

  async check(writers: readonly Writer[], other: Files = this.initial) {
    const expected = [...this.words, "Start"].sort()
    const copies = await Promise.all(
      writers.map(async ({ page }) => {
        let files: Files = {}
        await expect(async () => {
          files = await contents(page)
          expect(files[main]?.toString().split(" ").sort()).toEqual(expected)
          expect({ ...files, [main]: undefined }).toEqual({
            ...other,
            [main]: undefined,
          })
        }).toPass({ timeout: 45_000 })
        return files
      })
    )
    for (const copy of copies) expect(copy).toEqual(copies[0])
    return copies[0]!
  }

  async fresh(expected: Files) {
    // Only the session cookie crosses over. No IndexedDB or service worker.
    const reader = new Writer(await this.reader.newPage(), "New")
    await reader.open(this.id)
    expect(await contents(reader.page)).toEqual(expected)
  }
}

export const test = base.extend<{ team: Team }>({
  team: async ({ browser, context }, use) => {
    const team = new Team(browser, context)
    await use(team)
    await Promise.all(
      team.writers.map((writer) => writer.page.context().close())
    )
    expect(team.outside).toEqual([])
  },
})
export { expect }
