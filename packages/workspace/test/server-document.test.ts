import { ApiError } from "@unitex/server-api"
import { beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openCopies, type OfflineCopies } from "../src/server/copies.ts"
import {
  openServerDocument,
  type ServerHome,
} from "../src/server/server-document.ts"
import {
  addCopy,
  fakeClient,
  homeWith,
  links,
  type FakeLink,
  listed,
  mainText,
  newAccount,
  newId,
  stateOf,
  storedText,
} from "./fake-server.ts"

vi.mock("../src/server/link.ts", async () => ({
  createLink: (await import("./fake-server.ts")).fakeLink,
}))

beforeEach(() => {
  links.length = 0
})

async function newCopy(options?: { hasFile: boolean }) {
  const copies = openCopies(crypto.randomUUID(), newAccount())
  const id = newId()
  await copies.follow([listed(id)])
  return { copies, id, ...(await addCopy(copies, id, options)) }
}

async function open(home: ServerHome, id: ReturnType<typeof newId>) {
  const opened = await openServerDocument(home, id)
  if (!opened.ok) throw new Error(opened.problem.type)
  const link = links.at(-1)!
  return { session: opened.session, link }
}

/** As the server begins: it says the role, and then sends what it has. */
function connect(link: FakeLink) {
  link.onStatus(true)
  link.onScope(true)
  link.onSynced()
  link.onAllStored()
}

const added = new Uint8Array([4])

const hasUnsent = async (copies: OfflineCopies, id: ReturnType<typeof newId>) =>
  (await stateOf(copies, id))?.hasUnsent

test.each([
  ["before anything was compared", false],
  ["when it is added", true],
])("keeps a file that was never sent if access ends %s", async (_, isNew) => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { copies, id, hash } = await newCopy({ hasFile: isNew })
  const { client, files } = fakeClient()
  if (isNew) files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  if (isNew) {
    connect(link)
    await vi.waitFor(() => expect(client.findMissingFiles).toHaveBeenCalled())
    client.findMissingFiles = vi.fn(async () => {
      throw new ApiError(404, "not-found", "No")
    })
    const blob = { hash: await session.storage.blobs.put(added), size: 1 }
    session.project.addFiles([{ path: "b.png", blob }])
    await vi.waitFor(() => expect(client.findMissingFiles).toHaveBeenCalled())
    // Only the file is left.
    link.onAllStored()
    await session.save()
  }
  link.onEnd("no-access")
  await vi.waitFor(async () =>
    expect(await stateOf(copies, id)).toMatchObject({
      isLost: true,
      hasUnsent: true,
    })
  )
  // Then the page offers to download it.
  expect(session.sync.getState()).toMatchObject({
    isDeleted: false,
    hasUnsent: true,
  })
  await session.close()
})

test("deletes the copy when access ends and nothing is unsent", async () => {
  const { copies, id } = await newCopy()
  const { session, link } = await open(homeWith(copies), id)
  const remove = copies.remove
  // The folder must not take it for stored while it goes.
  const saved = vi.fn<(isStored: boolean) => void>()
  copies.remove = async (...input) => {
    saved(await session.save())
    await remove(...input)
  }
  link.onEnd("project-deleted")
  await vi.waitFor(() => expect(session.sync.getState().isDeleted).toBe(true))
  expect(saved).toHaveBeenCalledExactlyOnceWith(false)
  expect(await stateOf(copies, id)).toBeUndefined()
})

test("an edit from another window during the start stays unsent", async () => {
  const { copies, id } = await newCopy()
  const home = homeWith(copies)
  const first = await open(home, id)
  // The second window reads the disk slowly, and hears of the edit meanwhile.
  const load = copies.storage.documents.load.bind(copies.storage.documents)
  let goOn = () => {}
  const reading = vi
    .spyOn(copies.storage.documents, "load")
    .mockImplementationOnce(async (project) => {
      const stored = await load(project)
      await new Promise<void>((resolve) => (goOn = resolve))
      return stored
    })
  const opening = openServerDocument(homeWith(copies), id)
  await vi.waitFor(() => expect(reading).toHaveBeenCalled())
  mainText(first.session.project).insert(0, "Unsent. ")
  await vi.waitFor(async () =>
    expect(await storedText(copies, id)).toBe("Unsent. Hello")
  )
  goOn()
  const opened = await opening
  if (!opened.ok) throw new Error(opened.problem.type)
  const second = opened.session
  expect(mainText(second.project).toString()).toBe("Unsent. Hello")
  expect(second.sync.getState().hasUnsent).toBe(true)
  await second.close()
  await first.session.close()
  expect(await hasUnsent(copies, id)).toBe(true)
})

test("only what the server acknowledged or sent counts as sent", async () => {
  const { copies, id, hash } = await newCopy()
  const { client, files } = fakeClient()
  files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  connect(link)
  link.onStatus(false)
  mainText(session.project).insert(0, "Offline. ")

  // Someone else's edit arrives, and that says nothing about this one.
  const theirs = new Y.Doc()
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(session.project.doc))
  const before = Y.encodeStateVector(theirs)
  theirs.getMap("test").set("key", true)
  const update = Y.encodeStateAsUpdate(theirs, before)
  Y.applyUpdate(session.project.doc, update, link.provider)
  await session.save()
  expect(session.sync.getState().hasUnsent).toBe(true)
  expect(await hasUnsent(copies, id)).toBe(true)

  connect(link)
  expect(session.sync.getState().hasUnsent).toBe(false)
  await session.close()
  expect(await hasUnsent(copies, id)).toBe(false)
})

test("writes down again what was sent if that failed once", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { copies, id, hash } = await newCopy()
  const { client, files } = fakeClient()
  files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  connect(link)
  mainText(session.project).insert(0, "Sent. ")
  link.onAllStored()
  const change = vi.spyOn(copies.storage.infos, "change")
  change.mockRejectedValue(new Error("No"))
  await session.save()
  expect(await hasUnsent(copies, id)).toBe(true)
  change.mockRestore()
  await session.save()
  expect(await hasUnsent(copies, id)).toBe(false)
  await session.close()
})

test("what a viewer has here waits until they may edit again", async () => {
  const { copies, id, change } = await newCopy()
  await change((text) => text.insert(0, "Unsent. "))
  const { session, link } = await open(homeWith(copies), id)
  link.onStatus(true)
  link.onScope(false)
  link.onSynced()
  const { getState } = session.sync
  expect(getState()).toMatchObject({ isReadOnly: true, hasUnsent: true })

  // Such as a repair of the editor, which is for this window only so far.
  mainText(session.project).insert(0, "Repaired. ")
  await session.save()
  expect(await storedText(copies, id)).toBe("Unsent. Hello")
  link.onScope(true)
  expect(getState()).toMatchObject({ isReadOnly: false, hasUnsent: true })
  await session.save()
  expect(await storedText(copies, id)).toBe("Repaired. Unsent. Hello")
  expect(await hasUnsent(copies, id)).toBe(true)
  await session.close()
})
