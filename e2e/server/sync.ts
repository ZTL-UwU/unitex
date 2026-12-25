import type { Browser, Page } from "@playwright/test"

import { lines, replaceAll, waitForEditor } from "../app/app.ts"
import { openGate, type Gate } from "./gate.ts"
import {
  expect,
  password,
  people,
  startUnitexServer,
  test as base,
  type UnitexServer,
} from "./server.ts"

/** Someone at a computer of their own. They act in their first window. */
export class Person {
  readonly page: Page
  /** What their editor shows. */
  readonly text
  private readonly url: string
  private readonly gate: Gate

  constructor(page: Page, url: string, gate: Gate) {
    this.page = page
    this.text = lines(page)
    this.url = url
    this.gate = gate
  }

  /** What the app does behind its dialogs, which other tests go through. */
  async call<T>(method: string, path: string, data?: object): Promise<T> {
    const { url } = this
    const response = await this.page.request.fetch(`${url}/api/v1${path}`, {
      method,
      data,
      headers: { origin: url },
    })
    const answer = await response.text()
    expect(response.ok(), `${method} ${path}: ${answer}`).toBe(true)
    return (answer ? JSON.parse(answer) : null) as T
  }

  /** Creates a project on the server, and leaves one line in it. */
  async create(name: string, text = "The beginning."): Promise<string> {
    await this.page.goto("/")
    await this.page.getByRole("button", { name: "New project" }).click()
    await this.page.getByRole("textbox", { name: "Name" }).fill(name)
    await this.page.getByRole("button", { name: "Create" }).click()
    await waitForEditor(this.page)
    await replaceAll(this.page, text)
    return new URL(this.page.url()).pathname.split("/").at(-1)!
  }

  async open(id: string) {
    await this.page.goto(`/server/projects/${id}`)
    await waitForEditor(this.page)
  }

  /** Lets someone else in. */
  async invite(id: string, guest: Person, role: "editor" | "viewer") {
    const { token } = await this.call<{ token: string }>(
      "POST",
      `/projects/${id}/invitations`,
      { role, days: 1 }
    )
    await guest.call("POST", "/invitations/accept", { token })
  }

  async memberPath(id: string, name: string) {
    const path = `/projects/${id}/members`
    const members = await this.call<{ id: string; name: string }[]>("GET", path)
    return `${path}/${members.find((member) => member.name === name)!.id}`
  }

  /** Types at the start of the open file. */
  async type(text: string, page = this.page) {
    await lines(page).click()
    await page.keyboard.press("Control+Home")
    await page.keyboard.type(text)
  }

  async goOffline() {
    // `setOffline` alone leaves connections that are open. In this order,
    // because Chromium sometimes does not notice the end of one afterwards.
    this.gate.cut()
    await this.page.context().setOffline(true)
    await expect(
      this.page.getByRole("button", { name: "Offline" })
    ).toBeVisible()
  }

  goOnline = () => this.page.context().setOffline(false)
}

async function arrive(browser: Browser, { url }: UnitexServer, gate: Gate) {
  const context = await browser.newContext({
    baseURL: url,
    // The app opens without a connection through one.
    serviceWorkers: "allow",
  })
  return new Person(await context.newPage(), url, gate)
}

/** Ann runs the server. Ben has an account there. */
export const test = base.extend<{ ann: Person; ben: Person }, { gate: Gate }>({
  /** Between the browsers and the server. */
  gate: [
    // Playwright reads the fixtures a function needs from its first parameter.
    async ({}, use, { parallelIndex }) => {
      const gate = await openGate(4230 + parallelIndex, 4250 + parallelIndex)
      await use(gate)
      await gate.close()
    },
    { scope: "worker" },
  ],
  server: [
    async ({ gate }, use) => {
      const url = `http://127.0.0.1:${gate.port}`
      const server = await startUnitexServer(gate.port + 20, {
        UNITEX_URL: url,
      })
      await use({ ...server, url })
      await server.stop()
    },
    { scope: "worker" },
  ],
  ann: async ({ browser, server, gate, signIn }, use) => {
    const ann = await arrive(browser, server, gate)
    await signIn(ann.page, "ann")
    await use(ann)
    await ann.page.context().close()
  },
  ben: async ({ browser, server, gate, ann, signIn }, use) => {
    const ben = await arrive(browser, server, gate)
    const { token } = await ann.call<{ token: string }>(
      "POST",
      "/invitations",
      {
        days: 1,
      }
    )
    // Refused if the account is there from another test.
    await ben.page.request.post(`${server.url}/api/v1/sign-up`, {
      data: { ...people.ben, password, invitation: token },
      headers: { origin: server.url },
    })
    await signIn(ben.page, "ben")
    await use(ben)
    await ben.page.context().close()
  },
})

export { expect }
