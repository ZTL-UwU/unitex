import { choose, file, lines, tab, waitForEditor } from "../app/app.ts"
import { button, expect, test } from "./team.ts"

test("edits follow a file through a move while a different file is deleted", async ({
  team,
}) => {
  const writers = await team.start()
  const [a, b, c] = writers
  await Promise.all(writers.map((writer) => team.write(writer)))
  await choose(a.page, () => button(a.page, "Add files").first().click(), {
    name: "draft.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Draft"),
  })
  await file(b.page, "references.bib").click()
  await expect(lines(b.page)).toContainText("knuth1984")
  await file(c.page, "draft.txt").click()
  await c.insert("Discard")
  await file(a.page, "main.typ").click()
  await Promise.all([
    team.write(a),
    b.insert("Bibliography"),
    c.move("references.bib", "sources/books.bib"),
  ])
  await expect(tab(b.page, "books.bib")).toBeVisible()
  await Promise.all([
    team.write(a),
    b.insert("More"),
    (async () => {
      await file(c.page, "draft.txt").press("Delete")
      await c.page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Delete" })
        .click()
    })(),
  ])
  const files = await team.check(writers, {
    "sources/books.bib": Buffer.concat([
      Buffer.from("More Bibliography "),
      team.initial["references.bib"]!,
    ]),
  })
  await team.fresh(files)
})

test("repeated losses and an offline reload keep both sides of every edit", async ({
  team,
}) => {
  const writers = await team.start()
  const [a, b, c] = writers
  await b.page.evaluate(async () => void (await navigator.serviceWorker.ready))
  for (let round = 0; round < 3; round++) {
    await b.disconnect()
    const [local, remote] = await Promise.all([
      team.write(b),
      team.write(a),
      team.write(c),
    ])
    await expect(lines(c.page)).toContainText(remote)
    await expect(lines(b.page)).not.toContainText(remote)
    if (round === 1) {
      await b.page.reload()
      await waitForEditor(b.page)
      await expect(lines(b.page)).toContainText(local)
      await team.write(b)
    }
    await b.reconnect()
    await expect(lines(a.page)).toContainText(local)
    await expect(lines(b.page)).toContainText(remote)
  }
  await team.fresh(await team.check(writers))
})

test("disconnected writers lose permission while two others keep editing", async ({
  team,
}) => {
  const [a, b, c] = await team.start()
  const d = await team.arrive("Dee")
  await team.invite(a, d)
  await Promise.all([b.disconnect(), c.disconnect()])
  await Promise.all([
    b.insert("Private"),
    c.insert("Removed"),
    team.write(a),
    team.write(d),
  ])
  const path = "/projects/" + team.id + "/members"
  const members = await a.call<{ name: string; id: string }[]>("GET", path)
  const member = (name: string) =>
    path + "/" + members.find((m) => m.name === name)!.id
  await a.call("PATCH", member(b.name), { role: "viewer" })
  await a.call("DELETE", member(c.name))
  await Promise.all([
    b.reconnect(),
    c.reconnect(),
    team.write(a),
    team.write(d),
  ])
  await expect(button(b.page, "Read only")).toBeVisible()
  await expect(lines(b.page)).toContainText("Private")
  await expect(
    c.page.getByText("Some of your changes did not reach the server.")
  ).toBeVisible()
  await team.write(d)
  await team.fresh(await team.check([a, d]))
})
