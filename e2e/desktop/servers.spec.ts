import type { Page } from "@playwright/test"

import { fillNewProject, lines, replaceAll, waitForEditor } from "../app/app.ts"
import {
  people,
  startUnitexServer,
  type UnitexServer,
} from "../server/server.ts"
import { answerDialogs, askedIn, expect, test as base } from "./desktop.ts"
import {
  act,
  button,
  field,
  goHome,
  hostOf,
  join,
  project,
  servers,
} from "./servers.ts"

/** Two servers that know nothing of each other. */
const test = base.extend<{ servers: [UnitexServer, UnitexServer] }>({
  servers: async ({}, use, { parallelIndex }) => {
    const servers = await Promise.all([
      startUnitexServer(4270 + parallelIndex),
      startUnitexServer(4290 + parallelIndex),
    ])
    await use(servers)
    await Promise.all(servers.map((server) => server.stop()))
  },
})

/** Gives the only project another ID, as a server can whenever it wants. */
const setProjectId = (server: UnitexServer, id: string) =>
  server.sql(`
    BEGIN;
    SET LOCAL session_replication_role = replica;
    UPDATE project SET id = '${id}';
    UPDATE project_member SET project_id = '${id}';
    UPDATE project_file SET project_id = '${id}';
    UPDATE document SET project_id = '${id}';
    UPDATE document_update SET project_id = '${id}';
    COMMIT;`)

const idIn = (page: Page) => new URL(page.url()).pathname.split("/").at(-1)!

test("keeps the projects of this computer and of two servers apart", async ({
  servers: [a, b],
  start,
}) => {
  const { app, page } = await start()
  await answerDialogs(app, { button: "Connect" })
  await fillNewProject(page, "Paper", "LaTeX")
  await waitForEditor(page)
  await replaceAll(page, "Words on this computer")
  const id = idIn(page)
  await goHome(page)

  await join(page, a, "ann")
  await join(page, b, "ben")
  expect(await askedIn(app)).toEqual([
    `Connect to ${a.url}?`,
    `Connect to ${b.url}?`,
  ])

  // One goes up from here, and one begins there.
  await act(page, "Actions for Paper", "Upload to a server")
  const upload = page.getByRole("dialog", { name: "Upload Paper?" })
  await upload.getByRole("button", { name: hostOf(b) }).click()
  await upload.getByRole("button", { name: "Upload" }).click()
  await button(page, "Keep both").click()
  await button(page, "New project").click()
  await field(page, "Name").fill("Paper")
  await page.getByRole("combobox", { name: "Where" }).click()
  await page.getByRole("option", { name: hostOf(a) }).click()
  await button(page, "Create").click()
  await waitForEditor(page)
  await replaceAll(page, "Words on the first server")
  await goHome(page)
  await expect(project(page, "Paper")).toHaveCount(3)
  await expect(project(page, "not sent")).toHaveCount(0)

  // Both servers now say that theirs is the one of this computer.
  for (const server of [a, b]) await setProjectId(server, id)
  await page.reload()
  const places = {
    "On this computer": "Words on this computer",
    [`${hostOf(a)} · Owner`]: "Words on the first server",
    [`${hostOf(b)} · Owner`]: "Words on this computer",
  }
  await expect(project(page, "Paper")).toHaveCount(3)
  for (const [place, words] of Object.entries(places)) {
    await project(page, place).getByRole("link").click()
    await waitForEditor(page)
    expect(idIn(page)).toBe(id)
    await expect(lines(page)).toHaveText(words)
    await goHome(page)
  }

  // Leaving one server leaves everything else.
  await act(page, `Actions for ${hostOf(a)}`, "Sign out")
  await expect(servers(page)).toContainText("Not signed in")
  await expect(project(page, "Paper")).toHaveCount(2)
  await project(page, hostOf(b)).getByRole("link").click()
  await waitForEditor(page)
  await replaceAll(page, "Words on the second server")
  await goHome(page)
  await project(page, "On this computer").getByRole("link").click()
  await waitForEditor(page)
  await expect(lines(page)).toHaveText("Words on this computer")
  await app.close()

  const again = (await start()).page
  await expect(servers(again)).toContainText(`Signed in as ${people.ben.email}`)
  await expect(servers(again)).toContainText("Not signed in")
  await expect(project(again, "Paper")).toHaveCount(2)
})
