import { ApiError, type Account } from "@unitex/server-api"
import { strFromU8, unzipSync } from "fflate"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { openProjectMemory } from "../src/device-state.ts"
import { holdOpen } from "../src/project-lock.ts"
import {
  accountCopies,
  finishForgetting,
  forgetServer,
} from "../src/server/account-copies.ts"
import type { ServerConnection, ServerState } from "../src/server/connection.ts"
import { createProjectList } from "../src/server/project-list.ts"
import {
  openServerDocument,
  type ServerHome,
} from "../src/server/server-document.ts"
import { createStore } from "../src/store.ts"
import {
  addCopy,
  databaseNames,
  editsElsewhere,
  fakeClient,
  fakeTime,
  links,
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
  localStorage.clear()
})
afterEach(() => void vi.useRealTimers())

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
  const setState = (server: ServerState) => store.set({ server })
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
  return { server, files, become, setState }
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

test("two servers with the same account and project share nothing", async () => {
  const ann = newAccount()
  const id = newId()
  const removed = vi.fn()
  const [a, b] = ["A", "B"].map((name) => {
    const { server } = connectionOf(ann)
    server.client.listProjects = async () => [{ ...listed(id), name }]
    const accounts = accountCopies(server, {
      onRemoved: (project) => removed(name, project),
    })
    return {
      server,
      accounts,
      copies: accounts.homeOf(ann).copies,
      list: createProjectList(server, accounts),
    }
  })
  const stops = [a!, b!].map(({ list }) => list.follow())
  const names = ({ list }: typeof a & object) =>
    list.getState().projects?.map(({ name }) => name)
  await vi.waitFor(() => {
    expect(names(a!)).toEqual(["A"])
    expect(names(b!)).toEqual(["B"])
  })
  await addCopy(a!.copies, id)
  const { change } = await addCopy(b!.copies, id)
  await change((text) => text.insert(0, "Only for B. "))
  expect(await storedText(a!.copies, id)).toBe("Hello")
  expect(await storedText(b!.copies, id)).toBe("Only for B. Hello")

  // Deleting it because it opens anew from the server is no removal.
  await a!.copies.remove(id, { isBack: true })
  expect(removed).not.toHaveBeenCalled()
  await a!.copies.follow([listed(id)])
  await a!.copies.remove(id)
  expect(removed.mock.calls).toEqual([["A", id]])
  expect(await stateOf(b!.copies, id)).toMatchObject({ hasUnsent: true })
  for (const stop of stops) stop()
})

test("forgets only a server that was removed, also if that breaks off", async () => {
  const ann = newAccount()
  const id = newId()
  const make = async () => {
    const { server } = connectionOf(ann)
    const accounts = accountCopies(server)
    const { copies } = accounts.homeOf(ann)
    await copies.follow([listed(id)])
    const { change } = await addCopy(copies, id)
    await change((text) => text.insert(0, "Unsent. "))
    await accounts.close()
    return { origin: server.origin, name: copies.name }
  }
  const [a, b, c] = [await make(), await make(), await make()]
  const kept = async () => {
    const names = await databaseNames()
    return [a, b, c].map(({ name }) => names.includes(name))
  }

  // As when the list of servers could not be read.
  await finishForgetting([])
  expect(await kept()).toEqual([true, true, true])

  // The server is still there, and so is what was not sent to it.
  const refused = forgetServer(a.origin, () => Promise.reject(new Error("No")))
  await expect(refused).rejects.toThrow("No")
  await finishForgetting([])
  expect(await kept()).toEqual([true, true, true])

  localStorage.setItem(`unitex-account ${a.origin}`, "{}")
  await forgetServer(a.origin, async () => {})
  expect(JSON.stringify({ ...localStorage })).not.toContain(a.origin)
  expect(await kept()).toEqual([false, true, true])

  // The window ends after the server is gone, or before.
  void forgetServer(b.origin, () => new Promise(() => {}))
  void forgetServer(c.origin, () => new Promise(() => {}))
  await finishForgetting([c.origin])
  expect(await kept()).toEqual([false, false, true])
  await finishForgetting([])
  expect(await kept()).toEqual([false, false, true])
})

test("knows what waits here of someone else, also without the server", async () => {
  const ann = newAccount()
  const { server, become } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { change } = await addCopy(copies, id)
  await change((text) => text.insert(0, "Unsent. "))
  // It is theirs, and they can send it.
  expect(await accounts.isWaiting()).toBe(false)
  become(null)
  expect(await accounts.isWaiting()).toBe(true)
  await accounts.close()

  // After a restart, nobody has answered yet, or nobody does.
  for (const status of ["checking", "unreachable"] as const) {
    const again = connectionOf(ann, server.origin)
    again.setState({ status, account: null })
    const later = accountCopies(again.server)
    expect(await later.isWaiting(), status).toBe(true)
    await later.close()
  }
})

test("the list shows no projects of someone who left while nobody looked", async () => {
  const ann = newAccount()
  const { server, become } = connectionOf(ann)
  const id = newId()
  server.client.listProjects = async () => [listed(id)]
  const list = createProjectList(server, accountCopies(server))
  const stop = list.follow()
  await vi.waitFor(() => expect(list.getState().projects).toHaveLength(1))
  stop()
  become(null)
  expect(list.getState().projects).toBeNull()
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

  const { projects: unsent, isSilent } = await accounts.unsentOf(ann)
  expect(isSilent).toBe(false)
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

  const { projects } = await accounts.unsentOf(ann)
  const { zip } = await accounts.download(ann, projects)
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

test("goes on sending a file after errors that pass", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const ann = newAccount()
  const { server, files } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { hash } = await addCopy(copies, id, { hasFile: false })
  const take = server.client.uploadFile
  let failures = 0
  server.client.uploadFile = async (...input) => {
    if (++failures <= 3) throw new ApiError(503, "unavailable", "Later")
    await take(...input)
  }

  const later = fakeTime()
  const sending = accounts.sendUnsent(ann)
  await vi.waitFor(() => expect(links).toHaveLength(1))
  const [link] = links
  link!.onStatus(true)
  link!.onScope(true)
  link!.onSynced()
  link!.onAllStored()
  await later(40_000)
  expect(await sending).toBe(true)
  expect([...files]).toEqual([hash])
}, 20_000)

test("does not wait for a minute to send what nobody can add", async () => {
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  await addCopy(copies, id)
  const { updates, channel } = await editsElsewhere(
    copies.storage,
    id,
    "",
    " one",
    " two"
  )
  channel.close()
  await copies.storage.documents.append(id, updates[1]!)

  const later = fakeTime()
  const done = vi.fn()
  const sending = accounts.sendUnsent(ann).then(done)
  await vi.waitFor(() => expect(links).toHaveLength(1))
  const [link] = links
  link!.onStatus(true)
  link!.onScope(true)
  link!.onSynced()
  link!.onAllStored()
  await later(28_000)
  expect(done).not.toHaveBeenCalled()
  await later(12_000)
  await sending
  expect(done).toHaveBeenCalledExactlyOnceWith(false)
  vi.useRealTimers()

  // Whoever signs out can take it along, although it is not in the project.
  const { projects } = await accounts.unsentOf(ann)
  expect(projects).toMatchObject([{ id }])
  const { zip } = await accounts.download(ann, projects)
  expect(strFromU8(unzipSync(zip)["changes-not-added.txt"]!)).toBe(" two")
}, 20_000)

test("waits only once for a window that sleeps, and says so", async () => {
  const ann = newAccount()
  const { server } = connectionOf(ann)
  const accounts = accountCopies(server)
  const { copies } = accounts.homeOf(ann)
  const id = newId()
  await copies.follow([listed(id)])
  const { change } = await addCopy(copies, id)
  expect((await accounts.unsentOf(ann)).isSilent).toBe(false)

  // It has its lock, and does not hear the question.
  let wake = () => {}
  await new Promise<void>((held) => {
    void navigator.locks.request(
      `unitex-window ${server.origin} sleeping`,
      () => {
        held()
        return new Promise<void>((done) => (wake = done))
      }
    )
  })
  expect(await accounts.unsentOf(ann)).toEqual({ projects: [], isSilent: true })

  // Something is unsent here as well, so it looks several times.
  await change((text) => text.insert(0, "Unsent. "))
  const startedAt = performance.now()
  const { projects, isSilent } = await accounts.unsentOf(ann)
  expect(performance.now() - startedAt).toBeLessThan(5500)
  expect(projects).toMatchObject([{ id }])
  expect(isSilent).toBe(true)
  wake()
}, 20_000)
