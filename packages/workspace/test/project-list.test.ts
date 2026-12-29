import { ApiError, type Project } from "@unitex/server-api"
import { afterEach, expect, test, vi } from "vitest"

import type { AccountCopies } from "../src/server/account-copies.ts"
import type { ServerConnection, ServerState } from "../src/server/connection.ts"
import { openCopies } from "../src/server/copies.ts"
import { createProjectList } from "../src/server/project-list.ts"
import { createStore } from "../src/store.ts"
import {
  fakeClient,
  fakeTime,
  homeWith,
  listed,
  newAccount,
  newId,
} from "./fake-server.ts"

afterEach(() => void vi.useRealTimers())

/** The list of someone who has one project here already. */
async function start(status: "checking" | "ready") {
  const account = newAccount()
  const options = { signUp: "invitation", oidc: null } as const
  const store = createStore<{ server: ServerState }>({
    server:
      status === "ready" ? { status, account, options } : { status, account },
  })
  const { client } = fakeClient()
  let answer: (projects: Project[]) => void = () => {}
  client.listProjects = () => new Promise((resolve) => (answer = resolve))
  const server = {
    client,
    subscribe: store.subscribe,
    getState: () => store.getState().server,
  } as Partial<ServerConnection> as ServerConnection
  const offline = openCopies(crypto.randomUUID(), account)
  const [known, added] = [listed(newId()), listed(newId())]
  await offline.follow([known])
  const list = createProjectList(server, {
    homeOf: () => homeWith(offline, client),
    sendUnsent: async () => true,
  } as Partial<AccountCopies> as AccountCopies)
  const shown = () => list.getState().projects?.map(({ id }) => id)

  return {
    account,
    options,
    store,
    client,
    list,
    shown,
    known,
    added,
    answer: (projects: Project[]) => answer(projects),
  }
}

test("shows what is known here until the server has listed the projects", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { account, options, store, client, list, shown, known, added, answer } =
    await start("checking")
  const stop = list.follow()
  await vi.waitFor(() => expect(shown()).toEqual([known.id]))
  expect(list.getState().hasAnswered).toBe(false)

  store.set({ server: { status: "ready", account, options } })
  expect(shown()).toEqual([known.id])
  expect(list.getState().hasAnswered).toBe(false)
  answer([known, added])
  await vi.waitFor(() => expect(shown()).toEqual([known.id, added.id]))
  expect(list.getState().hasAnswered).toBe(true)

  // A failure is an end of waiting, too.
  client.listProjects = async () => {
    throw new ApiError(500, "internal", "No")
  }
  store.set({ server: { status: "ready", account: null, options } })
  expect(list.getState()).toMatchObject({ projects: null, hasAnswered: false })
  store.set({ server: { status: "ready", account, options } })
  await vi.waitFor(() => expect(list.getState().hasAnswered).toBe(true))
  expect(list.getState().problem).not.toBeNull()
  stop()
})

test("a server that never lists the projects is a problem, and asked again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const pass = fakeTime()
  const { client, list, shown, known, added, answer } = await start("ready")
  const ask = vi.spyOn(client, "listProjects")
  const stop = list.follow()
  await pass(20_000)
  expect(list.getState()).toMatchObject({ hasAnswered: false, problem: null })
  await pass(11_000)
  expect(list.getState().hasAnswered).toBe(true)
  expect(list.getState().problem).not.toBeNull()
  expect(shown()).toEqual([known.id])
  expect(ask).toHaveBeenCalledTimes(1)
  // It still counts if it comes after all.
  answer([known, added])
  await vi.waitFor(() => expect(shown()).toEqual([known.id, added.id]))
  expect(list.getState().problem).toBeNull()
  stop()
})

test("asks again when there was no answer", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const pass = fakeTime()
  const { client, list } = await start("ready")
  const ask = vi.spyOn(client, "listProjects")
  const stop = list.follow()
  await pass(42_000)
  expect(ask).toHaveBeenCalledTimes(2)
  stop()
})
