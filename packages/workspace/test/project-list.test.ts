import { ApiError, type Project } from "@unitex/server-api"
import { expect, test, vi } from "vitest"

import type { AccountCopies } from "../src/server/account-copies.ts"
import type { ServerConnection, ServerState } from "../src/server/connection.ts"
import { openCopies } from "../src/server/copies.ts"
import { createProjectList } from "../src/server/project-list.ts"
import { createStore } from "../src/store.ts"
import {
  fakeClient,
  homeWith,
  listed,
  newAccount,
  newId,
} from "./fake-server.ts"

test("shows what is known here until the server has listed the projects", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const account = newAccount()
  const store = createStore<{ server: ServerState }>({
    server: { status: "checking", account },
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

  const stop = list.follow()
  await vi.waitFor(() => expect(shown()).toEqual([known.id]))
  expect(list.getState().hasAnswered).toBe(false)

  const options = { signUp: "invitation", oidc: null } as const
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
