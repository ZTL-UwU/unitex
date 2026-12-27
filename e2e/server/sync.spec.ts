import type { Page } from "@playwright/test"
import { strFromU8, unzipSync } from "fflate"

import {
  choose,
  download,
  dragFromComputer,
  file,
  lines,
  tab,
} from "../app/app.ts"
import { fromMenu } from "../menus.ts"
import { expect, test, type Person } from "./sync.ts"

// Each test has its own server, database and network connections.
test.describe.configure({ mode: "parallel" })

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name })

const row = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ hasText: name })
/** What is in the main file of a zip that the app makes. */
async function downloadedText(page: Page, click: () => Promise<void>) {
  const { content } = await download(page, click)
  return strFromU8(unzipSync(content)["main.tex"]!)
}

/** Monaco writes some spaces as others. */
const textOf = async ({ text }: Person) =>
  (await text.textContent())!.replaceAll("\u00a0", " ")

/**
 * A Yjs update that inserts "Written too late." after text of an edit that
 * nobody has.
 */
const lateEdit = "AQEHBYQHBBFXcml0dGVuIHRvbyBsYXRlLgA="

/** One black pixel. */
const picture = {
  name: "dot.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    "base64"
  ),
}

test("two people work on one project, together and apart", async ({
  ann,
  ben,
}) => {
  const id = await ann.create("Thesis")
  await ann.invite(id, ben, "editor")
  await ben.open(id)
  await ann.type("Ann is here. ")
  await expect(ben.text).toContainText("Ann is here.")
  await ben.type("Ben too. ")
  await expect(ann.text).toContainText("Ben too.")

  // Both change the same line, and neither hears of the other.
  await ann.goOffline()
  await ben.goOffline()
  await ann.type("Written on a train. ")
  await ben.type("Written on a plane. ")
  await ann.goOnline()
  await ben.goOnline()
  for (const { text } of [ann, ben]) {
    await expect(text).toContainText("Written on a train.")
    await expect(text).toContainText("Written on a plane.")
  }
  const [first, second] = [await textOf(ann), await textOf(ben)]
  expect(first).toBe(second)

  // The connection of a browser without a network can stay open for long.
  await ann.page.context().setOffline(true)
  await expect(button(ann.page, "Offline")).toBeVisible({ timeout: 5000 })
  await ann.goOnline()
  await expect(button(ann.page, "Offline")).toHaveCount(0)
  // Nothing is there twice.
  expect(first).toHaveLength(
    "Written on a train. Written on a plane. Ben too. Ann is here. The beginning."
      .length
  )
})

test("a project opens without a connection, and keeps what is added", async ({
  ann,
  ben,
  gate,
}) => {
  const { page } = ann
  const id = await ann.create("Poster")
  await ann.invite(id, ben, "editor")
  // From now on, the app itself opens without a connection too.
  await page.evaluate(async () => void (await navigator.serviceWorker.ready))

  gate.shut(true)
  await ann.type("Without a connection. ")
  await choose(page, () => button(page, "Add files").first().click(), picture)
  await expect(page.getByRole("img", { name: "Image dot.png" })).toBeVisible()
  await page.close({ runBeforeUnload: false })
  const again = await ann.page.context().newPage()
  await again.goto(`/server/projects/${id}`)
  await file(again, "dot.png").click()
  await expect(again.getByRole("img", { name: "Image dot.png" })).toBeVisible()
  await tab(again, "main.tex").click()
  await expect(lines(again)).toContainText("Without a connection.")
  await again.goto("/")
  await expect(row(again, "Poster")).toContainText("Changes not sent yet")

  // From the list, too, everything is sent. Nobody has to open it.
  gate.shut(false)
  await again.reload()
  await expect(row(again, "Poster")).toBeVisible()
  await expect(row(again, "Poster")).not.toContainText("not sent")
  const incomplete = ben.page.getByText("The download is not complete")
  const downloadAll = () =>
    download(ben.page, () => fromMenu(ben.page, "File", "Download project"))
  const pictures = "**/files/*"
  await ben.page.route(pictures, (route) => route.abort())
  await ben.open(id)
  await expect(ben.text).toContainText("Without a connection.")
  await downloadAll()
  await expect(incomplete).toBeVisible()
  await ben.page.unroute(pictures)
  await file(ben.page, "dot.png").click()
  await expect(
    ben.page.getByRole("img", { name: "Image dot.png" })
  ).toBeVisible({ timeout: 20_000 })
  await downloadAll()
  await expect(incomplete).toHaveCount(0)
})

test("signing out deletes the copies, and warns before it loses any", async ({
  ann,
}) => {
  const { page } = ann
  const id = await ann.create("Budget")
  const context = page.context()
  // As behind a proxy that does not know WebSockets.
  await page.goto("/")
  await context.routeWebSocket(/sync/, (socket) => socket.close())
  await ann.open(id)
  await ann.type("Nobody else has this. ")
  const other = await context.newPage()
  // The other window can notice first that the copies are gone.
  await other.addInitScript(() => {
    const property = Object.getOwnPropertyDescriptor(
      BroadcastChannel.prototype,
      "onmessage"
    )!
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", {
      ...property,
      set(this: BroadcastChannel, listener: (event: MessageEvent) => void) {
        const delay = this.name === "unitex-account" ? 500 : 0
        property.set!.call(this, (event: MessageEvent) =>
          delay ? setTimeout(() => listener(event), delay) : listener(event)
        )
      },
    })
  })
  await other.goto(`/server/projects/${id}`)
  await expect(lines(other)).toContainText("Nobody else has this.")

  await button(page, /account of/).click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  const question = page.getByRole("alertdialog")
  await expect(question).toContainText("Budget")
  const kept = await downloadedText(page, () =>
    button(page, "Download").last().click()
  )
  expect(kept).toContain("Nobody else has this.")

  await question.getByRole("button", { name: "Sign out anyway" }).click()
  await expect(button(page, "Sign in")).toBeVisible()
  await expect(other.getByRole("textbox", { name: "Email" })).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await indexedDB.databases()).map(({ name }) => name)
      )
    )
    .not.toContainEqual(expect.stringContaining("unitex-server"))
  const left = await page.evaluate(() => JSON.stringify(localStorage))
  expect(left).not.toContain(id)
  expect(left).not.toContain("ann@example")
})

test("signing out says so if another window does not answer", async ({
  ann,
}) => {
  const { page } = ann
  const id = await ann.create("Asleep")
  const other = await page.context().newPage()
  // As if the browser had put it to sleep: it holds its lock and hears nothing.
  await other.addInitScript(() => {
    const property = Object.getOwnPropertyDescriptor(
      BroadcastChannel.prototype,
      "onmessage"
    )!
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", {
      ...property,
      set(this: BroadcastChannel, listener: unknown) {
        if (this.name.startsWith("unitex-unsent")) return
        property.set!.call(this, listener)
      },
    })
  })
  await other.goto(`/server/projects/${id}`)
  await expect(lines(other)).toContainText("The beginning.")

  const signOut = async () => {
    await button(page, /account of/).click()
    await page.getByRole("menuitem", { name: "Sign out" }).click()
  }
  await signOut()
  const question = page.getByRole("alertdialog")
  await expect(question).toContainText("Another window did not answer")
  await question.getByRole("button", { name: "Cancel" }).click()
  await other.close()
  await signOut()
  await expect(button(page, "Sign in")).toBeVisible()
})

test("says that a change can never be added, and lets go of it", async ({
  ann,
}) => {
  const { page } = ann
  const id = await ann.create("Gap")
  await expect(button(page, "Sending changes")).toHaveCount(0)
  // The last edit of a window that is gone, without the one before it.
  await page.evaluate(
    async ({ id, edit }) => {
      const databases = await indexedDB.databases()
      const name = databases.find(({ name }) =>
        name?.startsWith("unitex-server ")
      )!.name!
      const update = Uint8Array.from(atob(edit), (c) => c.charCodeAt(0))
      const channel = new BroadcastChannel(`unitex-project-${name}-${id}`)
      channel.postMessage({ type: "update", update, isFromServer: false })
      channel.close()
    },
    { id, edit: lateEdit }
  )
  await expect(button(page, "Sending changes")).toBeVisible()
  const notice = page.getByText("Some of your changes cannot be added")
  // It first looks for what is missing, for half a minute.
  await expect(notice).toBeVisible({ timeout: 45_000 })
  await expect(button(page, "Sending changes")).toHaveCount(0)
  const { name, content } = await download(page, () =>
    button(page, "Download the text").click()
  )
  expect(name).toBe("Gap, changes not added.txt")
  expect(content.toString()).toBe("Written too late.")

  const discard = async () => {
    await button(page, "Discard these changes").click()
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Discard these changes" })
      .click()
    await expect(page.getByRole("alertdialog")).toHaveCount(0)
  }
  // The browser refuses to write, so it is still there.
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("No", "UnknownError")
    }
    Object.assign(window, {
      allowWriting: () => (IDBObjectStore.prototype.put = put),
    })
  })
  await discard()
  await expect(page.getByText("could not be deleted")).toBeVisible()
  await expect(notice).toBeVisible()
  await page.evaluate("void allowWriting()")
  await discard()
  await expect(notice).toHaveCount(0)
  await expect(ann.text).toContainText("The beginning.")
  // It is not on the disk either.
  await page.goto("/")
  await expect(row(page, "Gap")).toBeVisible()
  await expect(row(page, "Gap")).not.toContainText("not sent")
})

test("what someone may do changes while they are there", async ({
  ann,
  ben,
}) => {
  const { page } = ben
  const id = await ann.create("Report")
  await ann.invite(id, ben, "viewer")
  await ben.open(id)
  await expect(ben.text).toContainText("The beginning.")
  await expect(button(page, "Read only")).toBeVisible()
  await expect(button(page, /New file|Add files/)).toHaveCount(0)
  await file(page, "main.tex").click({ button: "right" })
  await file(page, "main.tex").press("F2")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.getByRole("tree").getByRole("textbox")).toHaveCount(0)
  await expect(page.locator("[draggable=true]")).toHaveCount(0)
  expect(
    await dragFromComputer(page, file(page, "main.tex"), [import.meta.filename])
  ).toBe("none")
  await ben.type("Not allowed. ")
  await expect(ben.text).not.toContainText("Not allowed.")
  await page.goto("/")
  await expect(row(page, "Report")).toContainText("Viewer")
  await expect(row(page, "Report")).not.toContainText("only on this device")
  await ben.open(id)

  const member = await ann.memberPath(id, "Ben Example")
  await ann.call("PATCH", member, { role: "editor" })
  await expect(button(page, "Read only")).toHaveCount(0)
  await ben.type("Allowed now. ")
  await expect(ann.text).toContainText("Allowed now.")
  await expect(ann.text).not.toContainText("Not allowed.")

  // A name that they were typing stays, and they hear why it is of no use.
  await button(page, "New file").click()
  const name = page.getByRole("textbox", { name: "New file" })
  await name.fill("notes.tex")
  await ann.call("PATCH", member, { role: "viewer" })
  await expect(name).toHaveAccessibleDescription(/Ask an owner for edit access/)
  await page.keyboard.press("Enter")
  await expect(name).toHaveValue("notes.tex")
  await page.keyboard.press("Escape")
  await expect(name).toHaveCount(0)
  await expect(button(page, /New file|Add files/)).toHaveCount(0)
  await ann.call("PATCH", member, { role: "editor" })
  await expect(button(page, "Read only")).toHaveCount(0)

  // What the server does not take from a viewer waits until they may edit.
  await ben.goOffline()
  await ben.type("In between. ")
  await ann.call("PATCH", member, { role: "viewer" })
  await ben.goOnline()
  await expect(button(page, "Read only")).toBeVisible()
  await expect(ben.text).toContainText("In between.")
  await expect(ann.text).not.toContainText("In between.")
  await ann.call("PATCH", member, { role: "editor" })
  await expect(ann.text).toContainText("In between.")

  await ben.goOffline()
  await ben.type("Too late. ")
  await ann.call("DELETE", member)
  await ben.goOnline()
  await expect(
    page.getByText("Some of your changes did not reach the server.")
  ).toBeVisible()
  const kept = await downloadedText(page, () =>
    button(page, "Download").click()
  )
  expect(kept).toContain("Too late.")
  await button(page, "Delete from this device").click()
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Delete from this device" })
    .click()
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible()
  await expect(row(page, "Report")).toHaveCount(0)
  await expect(ann.text).not.toContainText("Too late.")
})
