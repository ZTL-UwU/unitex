import { randomUUID } from "node:crypto"

import type { Bytes } from "@unitex/project-model"
import {
  checkServer,
  createClient,
  matchRoute,
  type Client,
  type Fetch,
  type RouteName,
} from "@unitex/server-api"
import { z } from "zod"

import type { Input, Output } from "../messages.ts"
import { serverIdSchema, type ServerId } from "../project-key.ts"
import type { AddedServer } from "../servers.ts"
import { jsonFile } from "./json-file.ts"
import { parseServerAddress } from "./server-address.ts"
import { NoAnswer, type Ask } from "./server-answer.ts"

/** Each keeps a connection and a place in the list of projects. */
const maxServers = 20
const CHECK_MS = 15_000
/** Removing a server does not wait longer for it to end the session. */
const SIGN_OUT_MS = 5000

export interface ServersOptions {
  /** Keeps the list. The page cannot reach it. */
  file: string
  ask: Ask
  /** Asks whether to connect to a server that is not in the list. */
  askToAdd: (origin: string) => Promise<boolean>
  storeCookies: (server: ServerId) => Promise<void>
  /** Deletes the cookies of a server. */
  clearSession: (server: ServerId) => Promise<void>
}

/** Lets our client talk to one server. */
const fetchFrom =
  (ask: Ask, server: ServerId | null, signal?: AbortSignal): Fetch =>
  async (url, { method, body }) => {
    const { status, body: answer } = await ask(server, {
      method,
      url,
      body: body as string | Bytes | undefined,
      signal,
    })
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(new TextDecoder().decode(answer)) as unknown,
      arrayBuffer: async () => answer.buffer,
    }
  }

/** These change who is signed in, so their cookies must not get lost. */
const signsIn = new Set<RouteName>(["signIn", "signUp", "changePassword"])

/**
 * The servers that the person added. The page can only name one of them: it
 * never says to which address something goes.
 */
export function createServers(options: ServersOptions) {
  const { ask } = options
  const stored = jsonFile<AddedServer[]>(
    options.file,
    z.array(
      z.object({ id: serverIdSchema, origin: z.string() })
    ) as unknown as z.ZodType<AddedServer[]>,
    []
  )
  /** The person agreed to it already, but it did not answer. */
  let agreed: string | null = null
  let isAdding = false

  const list = () => stored.get()
  /** Throws if the person did not add it. */
  function originOf(server: ServerId): string {
    const found = list().find(({ id }) => id === server)
    if (!found) throw new Error("No such server")
    return found.origin
  }
  const clientOf = (server: ServerId, signal?: AbortSignal): Client =>
    createClient({
      origin: originOf(server),
      fetch: fetchFrom(ask, server, signal),
    })

  /** One at a time, or a script in the page could cover the screen in dialogs. */
  async function add(address: string): Promise<Output<"addServer">> {
    if (isAdding) return null
    isAdding = true
    try {
      return await addNow(address)
    } finally {
      isAdding = false
    }
  }

  async function addNow(address: string): Promise<Output<"addServer">> {
    const parsed = parseServerAddress(address)
    if ("problem" in parsed) return parsed
    const { origin } = parsed
    const known = () => list().find((server) => server.origin === origin)
    if (known()) return { server: known()! }
    if (list().length >= maxServers) return { problem: "too-many" }
    if (agreed !== origin && !(await options.askToAdd(origin))) return null
    agreed = origin
    try {
      const signal = AbortSignal.timeout(CHECK_MS)
      const agreement = await checkServer({
        origin,
        fetch: fetchFrom(ask, null, signal),
      })
      if (!agreement.ok) return { problem: `${agreement.outdated}-outdated` }
    } catch (error) {
      if (!(error instanceof NoAnswer)) return { problem: "not-unitex" }
      const to = error.to && URL.parse(error.to)?.origin
      return { problem: error.reason, ...(to && { to: to.slice(0, 300) }) }
    }
    const server = { id: randomUUID() as string as ServerId, origin }
    const before = list()
    try {
      stored.set([...before, server])
    } catch (error) {
      console.error("Could not remember a server:", error)
      // Otherwise it would be gone after a restart, and what is there with it.
      try {
        stored.set(before)
      } catch {
        // `before` holds all the same.
      }
      return { problem: "failed" }
    }
    agreed = null
    return { server }
  }

  async function remove(server: ServerId): Promise<void> {
    const client = clientOf(server, AbortSignal.timeout(SIGN_OUT_MS))
    stored.set(list().filter(({ id }) => id !== server))
    // Without an answer, the session ends by itself on the server.
    await client
      .signOut()
      .catch((error) => console.warn("Could not sign out:", error))
    await options.clearSession(server)
  }

  async function call({
    server,
    method,
    path,
    body,
  }: Input<"askServer">): Promise<Output<"askServer">> {
    const origin = originOf(server)
    const isVersion = method === "GET" && path === "/api/version"
    const found = matchRoute(method, path)
    // That one is for `signInWithBrowser`, which knows where it leads.
    if (!isVersion && (!found || found.name === "signInWithOidc")) {
      throw new Error("No such request")
    }
    try {
      const { status, body: answer } = await ask(server, {
        method,
        url: origin + (found?.path ?? path),
        ...(found?.route.body && { body: body ?? "" }),
      })
      if (found && signsIn.has(found.name)) await options.storeCookies(server)
      if (found?.name === "signOut" && status < 300) {
        await options.clearSession(server)
      }
      return { status, body: answer }
    } catch (error) {
      if (error instanceof NoAnswer) return { problem: error.reason }
      throw error
    }
  }

  return { list, isRead: stored.isRead, originOf, clientOf, add, remove, call }
}
export type Servers = ReturnType<typeof createServers>
