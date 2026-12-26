import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Page } from "@playwright/test"

import { standIn } from "@unitex/desktop/stand-in"
import { lines, replaceAll, sheet, waitForEditor } from "../app/app.ts"
import { fromMenu } from "../menus.ts"
import { openGate } from "../server/gate.ts"
import { password, people, startUnitexServer } from "../server/server.ts"
import { answerDialogs, expect, test } from "./desktop.ts"
import {
  act,
  addServer,
  button,
  field,
  goHome,
  hostOf,
  join as joinServer,
  project,
  servers,
} from "./servers.ts"

/** Invites someone into the only project, as whoever is signed in. */
const invite = (page: Page) =>
  page.evaluate(async () => {
    const [server] = (await unitexDesktop.getServers!()) as { id: string }[]
    const ask = async (method: string, path: string, body?: string) => {
      const request = { server: server!.id, method, path: `/api/v1${path}` }
      const answer = await unitexDesktop.askServer!({
        ...request,
        body,
      } as never)
      const bytes = (answer as { body: Uint8Array }).body
      return JSON.parse(new TextDecoder().decode(bytes))
    }
    const [{ id }] = await ask("GET", "/projects")
    const body = JSON.stringify({ role: "editor" })
    const { token } = await ask("POST", `/projects/${id}/invitations`, body)
    return token as string
  })

/** What a script in the page can try with a folder that was open. */
const writeAnyway = (page: Page, project: string) =>
  page.evaluate(async (project) => {
    const content = { kind: "text", text: "Of a script" }
    const files = [{ path: "main.tex", content }]
    const request = { op: "write", project, files, unavailable: [] }
    return unitexDesktop.folder!(request as never)
  }, project)
const closed = { ok: false, problem: "closed" }

test("what one account allowed does not hold for the next one", async ({
  data,
  start,
}, info) => {
  test.setTimeout(90_000)
  const port = 4270 + info.parallelIndex
  const gate = await openGate(port, port + 20)
  const url = `http://127.0.0.1:${port}`
  const real = await startUnitexServer(port + 20, { UNITEX_URL: url })
  try {
    const server = { ...real, url }
    await mkdir(join(data, "compilers"))
    await writeFile(
      join(data, "compilers", "stand-in.json"),
      JSON.stringify(standIn(process.execPath, "latexmk"))
    )
    const folder = info.outputPath("paper")
    await mkdir(folder)
    const written = () =>
      readFile(join(folder, "main.tex"), "utf8").catch(() => "")
    // From a server that was removed, just before the app ended.
    const choices = join(data, "choices.json")
    const left = `${crypto.randomUUID()}.${crypto.randomUUID()}@someone`
    await writeFile(choices, JSON.stringify({ [left]: { shellEscape: true } }))
    const { app, page } = await start()
    await expect.poll(() => readFile(choices, "utf8")).not.toContain(left)
    const settings = page.getByRole("dialog", {
      name: "Settings on this computer",
    })
    const openSettings = () =>
      fromMenu(page, "File", "Settings on this computer")

    await answerDialogs(app, { button: "Connect" })
    await joinServer(page, server, "ann")
    await button(page, "New project").click()
    await field(page, "Name").fill("Paper")
    await page.getByRole("combobox", { name: "Where" }).click()
    await page.getByRole("option", { name: hostOf(server) }).click()
    await button(page, "Create").click()
    await waitForEditor(page)
    await replaceAll(page, "\\shell\n")
    await openSettings()
    await answerDialogs(app, { button: "Allow" })
    await settings.getByRole("button", { name: "Allow" }).click()
    await expect(settings).toContainText("Allowed. The document can do")
    await answerDialogs(app, { folder, button: "Use this folder" })
    await settings.getByRole("button", { name: "Choose folder" }).click()
    await expect(settings).toContainText(folder)
    await page.keyboard.press("Escape")
    await expect(sheet(page, 1)).toContainText("programs --shell")
    await expect.poll(written).toBe("\\shell\n")
    const token = await invite(page)

    // Her session ends while something is not sent yet.
    gate.shut(true)
    await expect(button(page, "Reconnecting")).toBeVisible()
    await replaceAll(page, "\\shell\n% Ann")
    await expect.poll(written).toBe("\\shell\n% Ann")
    await goHome(page)
    await expect(project(page, "Paper")).toContainText("Changes not sent yet")
    await real.sql("DELETE FROM session")
    gate.shut(false)
    await page.reload()
    await expect(servers(page)).toContainText("Not signed in")
    const [chosen] = Object.keys(JSON.parse(await readFile(choices, "utf8")))
    const key = chosen!.split("@")[0]!
    expect(await writeAnyway(page, key)).toEqual(closed)

    // Someone else signs in on this computer, and opens the same project.
    await addServer(page, `${url}/invite#${token}`)
    await field(page, "Name").fill(people.ben.name)
    await field(page, "Email").fill(people.ben.email)
    await field(page, "Password").fill(password)
    await button(page, "Create account and join").click()
    await waitForEditor(page)
    await expect(sheet(page, 1)).toContainText("programs --no-shell")
    await replaceAll(page, "\\shell\n% Ben")
    await expect(sheet(page, 1)).toContainText("Ben")
    await openSettings()
    await expect(settings).toContainText("Choose a folder to use project files")
    await expect(settings).toContainText("Not allowed.")
    await page.keyboard.press("Escape")
    expect(await written()).toBe("\\shell\n% Ann")
    await goHome(page)
    await expect(project(page, "not sent")).toHaveCount(0)
    await act(page, `Actions for ${hostOf(server)}`, "Sign out")
    await expect(servers(page)).toContainText("Not signed in")

    // The first one finds everything as it was.
    await button(page, `Sign in: ${hostOf(server)}`).click()
    await field(page, "Email").fill(people.ann.email)
    await field(page, "Password").fill(password)
    await button(page, "Sign in").click()
    await project(page, "Paper").getByRole("link").click()
    await waitForEditor(page)
    // What she had not sent, together with what came meanwhile.
    for (const words of ["Ann", "Ben"]) {
      await expect(lines(page)).toContainText(words)
    }
    await replaceAll(page, "\\shell\n% Ann again")
    await expect(sheet(page, 1)).toContainText("programs --shell")
    await openSettings()
    await expect(settings).toContainText(folder)
    await expect(settings).toContainText("Allowed. The document can do")
    await page.keyboard.press("Escape")
    await expect.poll(written).toBe("\\shell\n% Ann again")

    // Whatever closes the question about unsent changes, the focus stays.
    gate.shut(true)
    await expect(button(page, "Reconnecting")).toBeVisible()
    await replaceAll(page, "Never sent")
    await goHome(page)
    const actions = `Actions for ${hostOf(server)}`
    const unsent = page.getByRole("alertdialog", { name: "not on the server" })
    await act(page, actions, "Remove")
    await unsent.getByRole("button", { name: "Cancel" }).click()
    await expect(button(page, actions)).toBeFocused()
    // Whether someone signed in here, only the server knows.
    await page.evaluate(async (server) => {
      const request = { server, method: "POST", path: "/api/v1/sign-in" }
      await unitexDesktop.askServer!({ ...request, body: "{}" } as never)
    }, key.split(".")[0]!)
    expect(await writeAnyway(page, key)).toEqual(closed)
    await act(page, actions, "Remove")
    await unsent.getByRole("button", { name: "Remove anyway" }).click()
    await expect(servers(page)).not.toContainText(hostOf(server))
    await expect(button(page, "Add a server")).toBeFocused()
    expect(await written()).toBe("Never sent")
  } finally {
    await gate.close()
    await real.stop()
  }
})
