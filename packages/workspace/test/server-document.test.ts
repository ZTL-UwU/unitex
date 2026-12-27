import { ApiError } from "@unitex/server-api"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import * as Y from "yjs"

import { textIn } from "../src/server/left-over.ts"
import { openCopies, type OfflineCopies } from "../src/server/copies.ts"
import {
  openServerDocument,
  type ServerHome,
} from "../src/server/server-document.ts"
import {
  addCopy,
  editsElsewhere,
  fakeClient,
  fakeTime,
  homeWith,
  links,
  type FakeLink,
  listed,
  mainText,
  newAccount,
  newId,
  passedOn,
  stateOf,
  storedText,
} from "./fake-server.ts"

vi.mock("../src/server/link.ts", async () => ({
  createLink: (await import("./fake-server.ts")).fakeLink,
}))

beforeEach(() => {
  links.length = 0
})
afterEach(() => void vi.useRealTimers())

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

test("a viewer who only opened a project has nothing unsent", async () => {
  // Someone else's project, and this device knows nothing of it.
  const other = await newCopy()
  const { updates } = await other.copies.storage.documents.load(other.id)
  const copies = openCopies(crypto.randomUUID(), newAccount())
  const { client } = fakeClient()
  client.getProject = async () => {
    await new Promise((done) => setTimeout(done, 50))
    return listed(other.id, "viewer")
  }
  const opening = open(homeWith(copies, client), other.id)
  await vi.waitFor(() => expect(links[0]?.isStarted).toBe(true))
  const link = links[0]!
  link.onStatus(true)
  link.onScope(false)
  for (const update of updates) Y.applyUpdate(link.doc, update, link.provider)
  link.onSynced()
  const { session } = await opening
  // The page can end at any moment, so the text is never here first.
  const expectStored = async (text: string) => {
    await vi.waitFor(async () =>
      expect(await storedText(copies, other.id)).toBe(text)
    )
    expect(await stateOf(copies, other.id)).toMatchObject({
      role: "viewer",
      hasUnsent: false,
    })
  }
  await expectStored("Hello")
  await other.change((text) => text.insert(5, " Ben"))
  const { updates: now } = await other.copies.storage.documents.load(other.id)
  Y.applyUpdate(link.doc, Y.mergeUpdates(now), link.provider)
  await expectStored("Hello Ben")
  await session.close()
})

test("the text of a project waits until this device knows of the project", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const other = await newCopy()
  const { updates } = await other.copies.storage.documents.load(other.id)
  const copies = openCopies(crypto.randomUUID(), newAccount())
  const { client } = fakeClient()
  let answer = () => {}
  const isAnswered = new Promise<void>((resolve) => (answer = resolve))
  client.getProject = vi
    .fn(async () => {
      await isAnswered
      return listed(other.id, "viewer")
    })
    .mockRejectedValueOnce(new ApiError(503, "internal", "Not now"))
  const opening = open(homeWith(copies, client), other.id)
  await vi.waitFor(() => expect(links[0]?.isStarted).toBe(true))
  const link = links[0]!
  link.onStatus(true)
  link.onScope(false)
  for (const update of updates) Y.applyUpdate(link.doc, update, link.provider)
  link.onSynced()
  const { session } = await opening
  expect(await session.save()).toBe(false)
  answer()
  await vi.waitFor(
    async () => expect(await storedText(copies, other.id)).toBe("Hello"),
    { timeout: 6000 }
  )
  expect(await hasUnsent(copies, other.id)).toBe(false)
  await session.close()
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

test("counts a file as unsent also if the server never answers", async () => {
  const { copies, id, hash } = await newCopy()
  const { client, files } = fakeClient()
  files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  connect(link)
  await vi.waitFor(() => expect(client.findMissingFiles).toHaveBeenCalled())
  client.findMissingFiles = vi.fn(() => new Promise<never>(() => {}))
  const blob = { hash: await session.storage.blobs.put(added), size: 1 }
  session.project.addFiles([{ path: "b.png", blob }])
  link.onAllStored()
  await vi.waitFor(() => expect(session.sync.getState().hasUnsent).toBe(true))
  await session.close()
})

test("still offers a file that was added while the server was asked", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { copies, id } = await newCopy()
  const { client } = fakeClient()
  client.findMissingFiles = vi.fn(() => new Promise<never>(() => {}))
  const { session, link } = await open(homeWith(copies, client), id)
  connect(link)
  await vi.waitFor(() => expect(client.findMissingFiles).toHaveBeenCalled())
  const blob = { hash: await session.storage.blobs.put(added), size: 1 }
  session.project.addFiles([{ path: "b.png", blob }])
  link.onAllStored()
  // The question about the first file still runs, so this one is not known.
  expect(session.sync.getState().hasUnsent).toBe(false)
  link.onEnd("no-access")
  await vi.waitFor(() =>
    expect(session.sync.getState()).toMatchObject({
      isDeleted: false,
      hasUnsent: true,
    })
  )
  await session.close()
})

test.each([false, true])(
  "what the server sent is not unsent if it comes in another order, mayWrite %s",
  async (mayWrite) => {
    const { copies, id, hash } = await newCopy()
    const { client, files } = fakeClient()
    files.add(hash)
    const { session, link } = await open(homeWith(copies, client), id)
    link.onStatus(true)
    link.onScope(mayWrite)
    link.onSynced()
    link.onAllStored()
    const seen: boolean[] = []
    session.sync.subscribe(() => seen.push(session.sync.getState().hasUnsent))
    const { updates, channel } = await editsElsewhere(
      copies.storage,
      id,
      copies.name,
      " one",
      " two"
    )
    channel.postMessage(passedOn(updates[1]!, true))
    await vi.waitFor(async () =>
      expect((await copies.storage.documents.load(id)).updates).toHaveLength(2)
    )
    expect(session.sync.getWaiting()).toBeNull()
    await session.save()
    expect(await hasUnsent(copies, id)).toBe(false)

    channel.postMessage(passedOn(updates[0]!, true))
    await vi.waitFor(() =>
      expect(mainText(session.project).toString()).toBe("Hello one two")
    )
    channel.close()
    await session.close()
    expect(seen).not.toContain(true)
    expect(await hasUnsent(copies, id)).toBe(false)
  }
)

test("says that an edit is stuck only once the server has not brought what is missing", async () => {
  const { copies, id, hash } = await newCopy()
  const { client, files } = fakeClient()
  files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  const { sync } = session
  connect(link)
  link.onStatus(false)
  const { updates, channel } = await editsElsewhere(
    copies.storage,
    id,
    copies.name,
    " one",
    " two"
  )
  const later = fakeTime()
  channel.postMessage(passedOn(updates[1]!))
  await later(60_000)
  // The window that has gone may have sent it.
  expect(sync.getState()).toMatchObject({
    hasUnsent: true,
    isSending: true,
    isStuck: false,
  })
  link.onStatus(true)
  link.onScope(true)
  link.onSynced()
  await later(250)
  expect(sync.getState()).toMatchObject({
    hasUnsent: true,
    isSending: false,
    isStuck: true,
  })
  expect(textIn(sync.getWaiting()!)).toBe(" two")

  // What is typed meanwhile is sent, and stays when the other is dropped.
  mainText(session.project).insert(0, "New. ")
  expect(sync.getState()).toMatchObject({ isSending: true, isStuck: true })
  await sync.dropStuck()
  expect(sync.getState()).toMatchObject({ isSending: true, isStuck: false })
  link.onAllStored()
  expect(sync.getState()).toMatchObject({ hasUnsent: false, isSending: false })
  vi.useRealTimers()
  channel.close()
  await session.close()
  expect(await storedText(copies, id)).toBe("New. Hello")
  expect(await hasUnsent(copies, id)).toBe(false)
}, 20_000)

test("a repair of what the server sent is unsent until the server has it", async () => {
  const { copies, id, hash } = await newCopy()
  const { client, files } = fakeClient()
  files.add(hash)
  const { session, link } = await open(homeWith(copies, client), id)
  connect(link)
  const { doc } = session.project
  const text = mainText(session.project)
  // As the editor does, in the middle of the change.
  text.observe((_, { origin }) => {
    if (origin !== link.provider) return
    text.insert(text.length, " repaired")
  })
  const { updates, channel } = await editsElsewhere(
    copies.storage,
    id,
    copies.name,
    " theirs"
  )
  channel.close()
  Y.applyUpdate(doc, updates[0]!, link.provider)
  expect(text.toString()).toBe("Hello theirs repaired")
  expect(session.sync.getState().hasUnsent).toBe(true)
  await session.save()
  expect(await hasUnsent(copies, id)).toBe(true)
  link.onAllStored()
  await session.save()
  expect(await hasUnsent(copies, id)).toBe(false)
  await session.close()
})
