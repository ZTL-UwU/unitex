import { once } from "node:events"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import { standIn } from "@unitex/desktop/stand-in"
import { findProblems } from "../accessibility.ts"
import {
  fillNewProject,
  lines,
  replaceAll,
  sheet,
  waitForEditor,
} from "../app/app.ts"
import { fromMenu } from "../menus.ts"
import { openGate } from "../server/gate.ts"
import { people, startUnitexServer } from "../server/server.ts"
import { answerDialogs, askedIn, expect, test as base } from "./desktop.ts"
import { startProvider } from "../server/oidc.ts"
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

/** What to stop after the test, also if it failed. The last one goes first. */
const test = base.extend<{ later: (stop: () => unknown) => void }>({
  later: async ({}, use) => {
    const stops: (() => unknown)[] = []
    await use((stop) => stops.push(stop))
    for (const stop of stops.reverse()) await stop()
  },
})

test("says what is wrong with a server, and follows it nowhere", async ({
  later,
  start,
}) => {
  const asked: string[] = []
  const elsewhere = createServer((request, response) => {
    asked.push(request.url!)
    response.end("{}")
  })
  elsewhere.listen(0, "127.0.0.1")
  later(() => elsewhere.close())
  await once(elsewhere, "listening")
  const other = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`

  // A server that can say anything.
  let api = { min: 1, max: 1 }
  let answer: "unitex" | "website" | "redirect" = "website"
  const hostile = createServer((request, response) => {
    if (answer === "website") return void response.end("<h1>My router</h1>")
    if (answer === "redirect") {
      const location = other + request.url!
      return void response.writeHead(307, { location }).end()
    }
    response.setHeader("content-type", "application/json")
    const isVersion = request.url === "/api/version"
    response.statusCode = isVersion ? 200 : 401
    response.end(
      JSON.stringify(
        isVersion
          ? { product: "unitex", release: "9", api }
          : { error: { code: "not-signed-in", message: "" } }
      )
    )
  })
  hostile.listen(0, "127.0.0.1")
  later(() => {
    hostile.closeAllConnections()
    hostile.close()
  })
  await once(hostile, "listening")
  const { port } = hostile.address() as AddressInfo
  const url = `http://127.0.0.1:${port}`

  const { app, page } = await start()
  await answerDialogs(app, { button: "Connect" })
  const dialog = await addServer(page, "http://127.0.0.1:1")
  await expect(dialog).toContainText("There is no server at this address")
  const add = async (address: string) => {
    await field(page, "Address").fill(address)
    await dialog.getByRole("button", { name: "Add" }).click()
  }
  await add(url)
  await expect(dialog).toContainText("unitex does not run on it")
  answer = "redirect"
  await add(url)
  await expect(dialog).toContainText(`It sends the app on to ${other}`)
  expect(await findProblems(page, { isDesktop: true })).toEqual([])
  answer = "unitex"
  api = { min: 99, max: 99 }
  await add(url)
  await expect(dialog).toContainText("The server is newer than this app")
  api = { min: 1, max: 1 }
  await add(url)
  await expect(dialog).toBeHidden()
  // The first one, and this one only once.
  expect(await askedIn(app)).toHaveLength(2)

  // A script in the page has no way to another address.
  const refused = await page.evaluate(async (other) => {
    const ask = unitexDesktop.askServer!
    const [server] = (await unitexDesktop.getServers!()) as { id: string }[]
    const say = (input: object) =>
      ask({ method: "GET", ...input } as never).then(
        () => "answered",
        () => "refused"
      )
    return Promise.all([
      say({ server: server!.id, path: other }),
      say({ server: server!.id, path: `@${other.slice(7)}/api/v1/session` }),
      say({ server: server!.id, path: "/admin" }),
      say({ server: crypto.randomUUID(), path: "/api/v1/session" }),
      say({ server: other, path: "/api/v1/session" }),
    ])
  }, other)
  expect(refused).toEqual(Array(5).fill("refused"))

  // It was updated since, or sends us away.
  // Its page says that it does not answer. The top bar has the same button.
  await expect(button(page, "Try again")).toBeVisible()
  await button(page, "All projects").first().click()
  api = { min: 99, max: 99 }
  await page.reload()
  await expect(servers(page)).toContainText("This app is older")
  answer = "redirect"
  await page.reload()
  await expect(servers(page)).toContainText("sends the app on to another")
  expect(asked).toEqual([])
})

test("goes on writing while the server is away, and sends it later", async ({
  data,
  later,
  start,
}, info) => {
  test.setTimeout(60_000)
  const gate = await openGate(
    4270 + info.parallelIndex,
    4290 + info.parallelIndex
  )
  later(gate.close)
  const url = `http://127.0.0.1:${gate.port}`
  const real = await startUnitexServer(gate.port + 20, { UNITEX_URL: url })
  later(real.stop)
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

  const first = await start()
  let { page } = first
  await answerDialogs(first.app, { button: "Connect" })
  await joinServer(page, server, "ann")
  await button(page, "New project").click()
  await field(page, "Name").fill("Paper")
  await page.getByRole("combobox", { name: "Where" }).click()
  await page.getByRole("option", { name: hostOf(server) }).click()
  await button(page, "Create").click()
  await waitForEditor(page)

  // Compilers, programs and the folder of this computer work for it as well.
  await replaceAll(page, "\\shell\n")
  await expect(sheet(page, 1)).toContainText("programs --no-shell")
  await fromMenu(page, "File", "Settings on this computer")
  const settings = page.getByRole("dialog", {
    name: "Settings on this computer",
  })
  await answerDialogs(first.app, { button: "Allow" })
  await settings.getByRole("button", { name: "Allow" }).click()
  await expect(settings).toContainText("Allowed. The document can do")
  await answerDialogs(first.app, { folder, button: "Use this folder" })
  await settings.getByRole("button", { name: "Choose folder" }).click()
  await expect(settings).toContainText(folder)
  await page.keyboard.press("Escape")
  await expect(sheet(page, 1)).toContainText("programs --shell")
  await expect.poll(written).toBe("\\shell\n")
  // The main process asked the server for the name.
  expect((await askedIn(first.app)).join()).toContain(hostOf(server))

  gate.shut(true)
  await expect(button(page, "Reconnecting")).toBeVisible()
  await replaceAll(page, "Written without the server")
  await expect.poll(written).toBe("Written without the server")
  await goHome(page)
  const missing = `Your projects on ${hostOf(server)} could not be loaded`
  await expect(page.getByText(missing)).toBeVisible()
  await expect(project(page, "Paper")).toContainText("Changes not sent yet")
  expect(await findProblems(page, { isDesktop: true })).toEqual([])
  await first.app.close()

  // Also after a restart.
  ;({ page } = await start())
  await expect(servers(page)).toContainText("The server cannot be reached")
  await project(page, "Paper").getByRole("link").click()
  await waitForEditor(page)
  await expect(lines(page)).toHaveText("Written without the server")
  await goHome(page)
  const remove = () => act(page, `Actions for ${hostOf(server)}`, "Remove")
  await remove()
  const unsent = page.getByRole("alertdialog", { name: "not on the server" })
  await expect(unsent).toContainText("Paper")
  await unsent.getByRole("button", { name: "Cancel" }).click()

  gate.shut(false)
  await button(page, "Try again").first().click()
  await expect(servers(page)).toContainText("Signed in as")
  await expect(project(page, "Paper")).not.toContainText("not sent")

  // With the server goes what this computer keeps of it.
  await remove()
  await page
    .getByRole("alertdialog", { name: `Remove ${hostOf(server)}?` })
    .getByRole("button", { name: "Remove" })
    .click()
  await expect(servers(page)).not.toContainText(hostOf(server))
  await expect(project(page, "Paper")).toHaveCount(0)
  await expect
    .poll(async () =>
      JSON.parse(await readFile(join(data, "choices.json"), "utf8"))
    )
    .toEqual({})
  expect(await written()).toBe("Written without the server")
  await fillNewProject(page, "Here", "LaTeX")
  await waitForEditor(page)
})

for (const name of ["Lab", "Google"]) {
  test(`signs in with ${name} in the person's own browser`, async ({
    later,
    start,
  }, info) => {
    const provider = await startProvider(people.ben)
    later(provider.stop)
    const server = await startUnitexServer(
      4270 + info.parallelIndex,
      name === "Google" ? provider.google : provider.settings
    )
    later(server.stop)
    const { app, page } = await start()
    await answerDialogs(app, { button: "Connect" })
    await addServer(page, server.url)
    await field(page, "Setup code").fill(server.setupCode)
    // In place of the browser.
    await answerDialogs(app, { button: "Open" })
    await app.evaluate(({ shell }) => {
      shell.openExternal = (address) => {
        ;(globalThis as { opened?: string }).opened = address
        return Promise.resolve()
      }
    })
    const opened = () =>
      app.evaluate(() => (globalThis as { opened?: string }).opened ?? "")
    await button(page, `Continue with ${name}`).click()
    await expect(page.getByText("Continue in your browser")).toBeVisible()
    await expect.poll(opened).toContain(provider.issuer)
    expect(new URL(await opened()).origin).toBe(provider.issuer)
    expect(await findProblems(page, { isDesktop: true })).toEqual([])

    const answer = await fetch(await opened())
    expect(answer.url).toMatch(/^http:\/\/127\.0\.0\.1:/)
    expect(await answer.text()).toContain("unitex")
    await expect(servers(page)).toContainText(
      `Signed in as ${people.ben.email}`
    )
  })
}
