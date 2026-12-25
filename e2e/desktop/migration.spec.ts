import { createHash } from "node:crypto"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import type { Page } from "@playwright/test"
import { documentOf } from "@unitex/workspace/projects"
type ContentHash = Extract<
  Parameters<typeof documentOf>[0]["files"][number],
  { blob: unknown }
>["blob"]["hash"]

import { lines, waitForEditor } from "../app/app.ts"
import { expect, test } from "./desktop.ts"

test("takes over D1 text, files and history and reopens them after restart", async ({
  start,
}) => {
  const { app, page } = await start()
  await expect(page.getByText("No projects yet")).toBeVisible()
  const id = crypto.randomUUID()
  const version = { id: crypto.randomUUID(), createdAt: 1, name: "First draft" }
  const file = [0, 255, 42]
  const hash = createHash("sha256").update(Uint8Array.from(file)).digest("hex")
  const document = (text: string) =>
    Array.from(
      documentOf({
        target: { language: "typst", version: "0.15.1" },
        main: "main.typ",
        files: [
          { path: "main.typ", text },
          {
            path: "image.bin",
            blob: { hash: hash as ContentHash, size: file.length },
          },
        ],
      })
    )
  const state = document("Earlier draft")

  // Use the empty D1 stores opened on first launch and rewind only the
  // completion flag in this test profile. Reload runs the real takeover.
  await page.evaluate(
    ({ id, version, file, hash, state, update }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("unitex")
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction(db.objectStoreNames, "readwrite")
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
          tx.objectStore("projects").put({
            id,
            name: "Old paper",
            createdAt: 1,
            updatedAt: 2,
          })
          tx.objectStore("updates").add({
            project: id,
            update: Uint8Array.from(update),
          })
          tx.objectStore("versions").put({
            project: id,
            version,
            state: Uint8Array.from(state),
          })
          tx.objectStore("blobs").put(Uint8Array.from(file), hash)
          tx.objectStore("blobInfo").put({
            hash,
            size: file.length,
            storedAt: 1,
          })
        }
      }),
    { id, version, file, hash, state, update: document("Latest draft") }
  )
  const folder = await app.evaluate(({ app }) => app.getPath("userData"))
  {
    using db = new DatabaseSync(join(folder, "projects.sqlite"))
    db.exec("UPDATE migration SET done=0")
  }
  await page.reload()

  async function check(page: Page) {
    await page.getByRole("link", { name: "Old paper" }).click()
    await waitForEditor(page)
    await expect(lines(page)).toContainText("Latest draft")
    const data = await page.evaluate(
      async ({ id, hash, version }) => {
        const storage = unitexDesktop.storage!
        async function bytes(input: unknown) {
          const reply = (await storage(input)) as {
            value: { data: Uint8Array }
          }
          return Array.from(reply.value.data)
        }
        return {
          file: await bytes({ op: "blob", hash }),
          state: await bytes({ op: "version", project: id, id: version.id }),
          versions: await storage({ op: "versions", project: id }),
        }
      },
      { id, hash, version }
    )
    expect(data.file).toEqual(file)
    expect(data.state).toEqual(state)
    expect(data.versions).toMatchObject({
      value: expect.arrayContaining([version]),
    })
  }
  await check(page)
  const old = await page.evaluate(
    () =>
      new Promise<number[]>((resolve, reject) => {
        const request = indexedDB.open("unitex")
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction(db.objectStoreNames)
          const counts = Array.from(db.objectStoreNames, (name) =>
            tx.objectStore(name).count()
          )
          tx.oncomplete = () => {
            db.close()
            resolve(counts.map((count) => count.result))
          }
          tx.onabort = () => reject(tx.error)
        }
      })
  )
  expect(old).toEqual([0, 0, 0, 0, 0])
  await app.close()
  const restarted = await start()
  await check(restarted.page)
})
