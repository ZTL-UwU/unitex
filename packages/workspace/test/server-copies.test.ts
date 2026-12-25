import { hashContent } from "@unitex/project-model"
import { expect, test } from "vitest"

import { keepOnlyUnsent, openCopies } from "../src/server/copies.ts"
import {
  addCopy,
  databaseNames,
  listed,
  newAccount,
  newId,
  picture,
  stateOf,
} from "./fake-server.ts"

/** An account of its own, on a server that nobody else in the test uses. */
const newCopies = (server = crypto.randomUUID()) =>
  openCopies(server, newAccount())

test("knows whether the server has everything", async () => {
  const copies = newCopies()
  const id = newId()
  await copies.follow([listed(id)])
  expect(await stateOf(copies, id)).toMatchObject({ isHere: false })
  const { change, confirm } = await addCopy(copies, id)
  expect(await stateOf(copies, id)).toMatchObject({
    isHere: true,
    hasUnsent: false,
  })

  await change((text) => text.insert(0, "x"))
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: true })
  const { confirmed } = (await copies.storage.infos.get(id))!
  await confirm()
  // A window that has not heard of it yet writes down what it knows.
  await copies.storage.infos.change(id, { confirmed })
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: false })
  await change((text) => text.delete(1, 2))
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: true })
  await confirm()
  // It has sent nothing itself, and forgets nothing that another window sent.
  await copies.storage.infos.change(id, { filesOnServer: [] })
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: false })
  const filesNotOnServer = [await hashContent(picture)]
  await copies.storage.infos.change(id, { filesNotOnServer })
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: true })
})

test("deletes copies of projects that are gone, but nothing unsent", async () => {
  const copies = newCopies()
  const [stays, gone, unsent] = [newId(), newId(), newId()]
  await copies.follow([listed(stays), listed(gone), listed(unsent)])
  await addCopy(copies, gone)
  const { change } = await addCopy(copies, unsent)
  await change((text) => text.insert(0, "x"))

  await copies.follow([listed(stays, "viewer")])
  expect(await stateOf(copies, stays)).toMatchObject({ role: "viewer" })
  expect(await stateOf(copies, gone)).toBeUndefined()
  expect(await stateOf(copies, unsent)).toMatchObject({ isLost: true })
  expect((await copies.storage.documents.load(gone)).updates).toEqual([])
  // The other project still needs the picture.
  const hash = await hashContent(picture)
  expect(await copies.storage.blobs.has(hash)).toBe(true)
  await copies.remove(unsent)
  expect(await copies.storage.blobs.has(hash)).toBe(false)

  await copies.follow([listed(stays), listed(unsent)])
  expect(await stateOf(copies, unsent)).toMatchObject({ isLost: false })
})

test("keeps only what is unsent of someone who is gone", async () => {
  const server = crypto.randomUUID()
  const [copies, others] = [newCopies(server), newCopies(server)]
  const [sent, unsent] = [newId(), newId()]
  await copies.follow([listed(sent), listed(unsent)])
  await addCopy(copies, sent)
  const { change, confirm } = await addCopy(copies, unsent)
  await change((text) => text.insert(0, "x"))
  expect(await others.list()).toEqual([])

  expect(await keepOnlyUnsent(copies)).toBe("unsent")
  expect((await copies.list()).map(({ id }) => id)).toEqual([unsent])
  await confirm()
  expect(await keepOnlyUnsent(copies)).toBe("nothing")
  expect(await databaseNames()).not.toContain(copies.name)
  expect(copies.storage.isGone()).toBe(true)
})
