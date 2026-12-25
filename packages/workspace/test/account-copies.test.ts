import { ApiError, type Account } from "@unitex/server-api"
import { strFromU8, unzipSync } from "fflate"
import { beforeEach, expect, test, vi } from "vitest"

import { openProjectMemory } from "../src/device-state.ts"
import { holdOpen } from "../src/project-lock.ts"
import { accountCopies } from "../src/server/account-copies.ts"
import type { ServerConnection, ServerState } from "../src/server/connection.ts"
import {
  openServerDocument,
  type ServerHome,
} from "../src/server/server-document.ts"
import { createStore } from "../src/store.ts"
import {
  addCopy,
  databaseNames,
  fakeClient,
  links,
  listed,
  mainText,
  newAccount,
  newId,
  stateOf,
} from "./fake-server.ts"

vi.mock("../src/server/link.ts", async () => ({
  createLink: (await import("./fake-server.ts")).fakeLink,
}))

beforeEach(() => {
  links.length = 0
  localStorage.clear()
})

/** One window's connection to a server, with `account` signed in. */
function connectionOf(
  account: Account,
  origin = `https://${crypto.randomUUID()}.example`
) {
  const { client, files } = fakeClient()
  const options = { signUp: "invitation", oidc: null } as const
  const ready = (account: Account | null): ServerState => ({
    status: "ready",
    account,
    options,
  })
  const store = createStore<{ server: ServerState }>({ server: ready(account) })
  const become = (account: Account | null) => {
    current = account
    store.set({ server: ready(account) })
  }
  let current: Account | null = account
  client.getSession = async () => ({ account: current })
  const server: ServerConnection = {
    client,
    origin,
    getState: () => store.getState().server,
    subscribe: store.subscribe,
    refresh: async () => {},
    accountChanged: async () => {},
    signedOut: () => become(null),
    close: () => {},
  }
  return { server, files, become }
}

test("sends a file from the list whose first upload failed", async () => {
  const ann = newAccount()
  const { server, files } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { hash } = await addCopy(copies, id, { hasFile: false })
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: true })

  const sending = accounts.sendUnsent(ann)
  await vi.waitFor(() => expect(links).toHaveLength(1))
  const [link] = links
  link!.onStatus(true)
  link!.onScope(true)
  link!.onSynced()
  link!.onAllStored()
  expect(await sending).toBe(true)
  expect([...files]).toEqual([hash])
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: false })
})

test("sends the text even if a file is refused", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const refuse = vi.fn(async () => {
    throw new ApiError(413, "too-large", "No")
  })
  server.client.uploadFile = refuse
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { hash, change } = await addCopy(copies, id, { hasFile: false })
  await change((text) => text.insert(0, "Unsent. "))

  const sending = accounts.sendUnsent(ann)
  await vi.waitFor(() => expect(links).toHaveLength(1))
  const [link] = links
  link!.onStatus(true)
  link!.onScope(true)
  link!.onSynced()
  await vi.waitFor(() => expect(refuse).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 100))
  // The text takes longer than the file.
  link!.onAllStored()
  expect(await sending).toBe(false)
  await copies.storage.infos.change(id, { filesOnServer: [hash] })
  expect(await stateOf(copies, id)).toMatchObject({ hasUnsent: false })
})

async function open(home: ServerHome, id: ReturnType<typeof newId>) {
  const opened = await openServerDocument(home, id)
  if (!opened.ok) throw new Error(opened.problem.type)
  return opened.session
}

test("before signing out, asks for what no database has yet", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const home = accounts.homeOf(ann)
  const elsewhere = accountCopies(connectionOf(ann, server.origin).server)
  const homeElsewhere = elsewhere.homeOf(ann)
  const [id, idElsewhere] = [newId(), newId()]
  await home.copies.follow([listed(id), listed(idElsewhere)])
  await addCopy(home.copies, id)
  await addCopy(home.copies, idElsewhere)

  // The disk refuses what is typed here, and never answers another window.
  const here = await open(home, id)
  mainText(here.project).insert(0, "Stored. ")
  expect(await here.save()).toBe(true)
  vi.spyOn(home.copies.storage.documents, "append").mockRejectedValue(
    new Error("No")
  )
  mainText(here.project).insert(0, "Not stored. ")
  expect(await here.save()).toBe(false)
  const there = await open(homeElsewhere, idElsewhere)
  vi.spyOn(homeElsewhere.copies.storage.documents, "append").mockReturnValue(
    new Promise(() => {})
  )
  mainText(there.project).insert(0, "Just typed. ")

  const unsent = await accounts.unsentOf(ann)
  expect(unsent.map((project) => project.id).sort()).toEqual(
    [id, idElsewhere].sort()
  )
  const { zip } = await accounts.download(ann, unsent)
  const texts = Object.entries(unzipSync(zip)).flatMap(([path, bytes]) =>
    path.endsWith(".typ") ? [strFromU8(bytes)] : []
  )
  expect(texts.sort()).toEqual([
    "Just typed. Hello",
    "Not stored. Stored. Hello",
  ])
  // This window has one session of each project, and nothing got in its way.
  expect(links.filter(({ url }) => url.includes(id))).toHaveLength(1)
  expect(home.open.get(id)).toBe(here)
})

test("downloads what any window and the disk have of a project", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const elsewhere = accountCopies(connectionOf(ann, server.origin).server)
  const homes = [accounts.homeOf(ann), elsewhere.homeOf(ann)]
  const { copies } = homes[0]!
  const id = newId()
  await copies.follow([listed(id)])
  const { change } = await addCopy(copies, id)
  const windows = [await open(homes[0]!, id), await open(homes[1]!, id)]
  await change((text) => text.insert(0, "Stored. "))
  for (const { copies } of homes) {
    vi.spyOn(copies.storage.documents, "append").mockRejectedValue(
      new Error("No")
    )
  }
  // As if they no longer heard of each other.
  vi.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(
    () => {}
  )
  mainText(windows[0]!.project).insert(0, "One. ")
  mainText(windows[1]!.project).insert(0, "Two. ")
  vi.mocked(BroadcastChannel.prototype.postMessage).mockRestore()

  const { zip } = await accounts.download(ann, await accounts.unsentOf(ann))
  const [text] = Object.entries(unzipSync(zip)).flatMap(([path, bytes]) =>
    path.endsWith(".typ") ? [strFromU8(bytes)] : []
  )
  expect(text!.match(/\w+(?=\.)/g)?.sort()).toEqual(["One", "Stored", "Two"])
})

test("connects only as the person whose copy it is", async () => {
  const [ann, ben] = [newAccount(), newAccount("Ben")]
  const { server, become } = connectionOf(ann)
  const { admit } = accountCopies(server).homeOf(ann)
  expect(await admit()).toBe("ok")
  become(ben)
  expect(await admit()).toBe("signed-out")
  server.client.getSession = async () => {
    throw new Error("Down")
  }
  expect(await admit()).toBe("unreachable")
})

test("signing out leaves nothing, whatever a window still does", async () => {
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const home = accounts.homeOf(ann)
  const id = newId()
  await home.copies.follow([listed(id)])
  await addCopy(home.copies, id)
  const session = await open(home, id)
  const left = openProjectMemory(session.memory).state

  await accounts.signOut(ann, async () => {
    // The window goes to the list, which reads the copies, and the project
    // writes down how it was left.
    await accounts.homeOf(ann).copies.list()
    session.memory.write(left)
    void session.close()
  })
  session.memory.write(left)
  await accounts
    .homeOf(ann)
    .copies.list()
    .catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(await databaseNames()).not.toContain(home.copies.name)
  expect(Object.keys(localStorage)).toEqual([])
})

test("another window does not keep what signing out deletes", async () => {
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { change } = await addCopy(copies, id)
  await change((text) => text.insert(0, "Unsent. "))
  const key = "unitex-offline-copies"
  const before = localStorage.getItem(key)!
  expect(before).not.toContain(ann.email)

  // It has not heard of it, and shows the list of projects.
  const elsewhere = connectionOf(ann, server.origin)
  const others = accountCopies(elsewhere.server)
  await accounts.signOut(ann, async () => {
    const list = others.homeOf(ann).copies.list()
    await expect(list).rejects.toThrow()
    expect(localStorage.getItem(key)).toContain(`"isOver":true`)
    // Or it writes at the same moment.
    localStorage.setItem(key, before)
  })
  expect(await databaseNames()).not.toContain(copies.name)
  await others.homeOf(ann).copies.list()
  elsewhere.become(null)
  await others.isWaiting()
  expect(await databaseNames()).not.toContain(copies.name)
  expect(Object.keys(localStorage)).toEqual([])
})

test("deletes nothing of someone who signs in again meanwhile", async () => {
  const ann = newAccount()
  const { server, become } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  await addCopy(copies, id)

  // The session ends while a window has the project open.
  const release = await holdOpen(id, copies.name)
  become(null)
  await new Promise((resolve) => setTimeout(resolve, 200))
  become(ann)
  const again = accounts.homeOf(ann).copies
  const next = newId()
  await again.follow([listed(id), listed(next)])
  release()
  await accounts.isWaiting()
  expect(await databaseNames()).toContain(copies.name)
  expect(await stateOf(again, next)).toBeDefined()
})
