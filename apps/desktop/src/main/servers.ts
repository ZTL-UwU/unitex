import { randomUUID } from "node:crypto"

import type { Bytes } from "@unitex/project-model"
import {
  ApiError,
  checkServer,
  createClient,
  matchRoute,
  routes,
  sendFile,
  type Client,
  type Fetch,
  type RouteName,
} from "@unitex/server-api"
import { z } from "zod"

import type { Input, Output } from "../messages.ts"
import { serverIdSchema, type ServerId } from "../project-key.ts"
import type { AddedServer } from "../servers.ts"
import { jsonFile } from "./json-file.ts"
import { isLinkFrom, parseServerAddress } from "./server-address.ts"
import {
  NoAnswer,
  type Ask,
  type NetAnswer,
  type NetRequest,
} from "./server-answer.ts"

/** Each keeps a connection and a place in the list of projects. */
const maxServers = 20
const CHECK_MS = 15_000
/** Removing a server does not wait longer for it to end the session. */
const SIGN_OUT_MS = 5000

export interface ServersOptions {
  /** Keeps the list. The page cannot reach it. */
  file: string
  ask: Ask
  /** Asks whether the person trusts a server that is not in the list. */
  askToAdd: (origin: string) => Promise<boolean>
  storeCookies: (server: ServerId) => Promise<void>
  /** Deletes the cookies of a server. */
  clearSession: (server: ServerId) => Promise<void>
  /**
   * Someone else is signed in to a server, or nobody. `hasEnded`: a session
   * ended by itself, so its page may still finish what it does.
   */
  onAccount: (server: ServerId, hasEnded: boolean) => void
  /** Someone signed out, so what they chose there goes. */
  onSignedOut: (server: ServerId, account: string) => Promise<unknown>
}

interface KnownServer extends AddedServer {
  /**
   * Who was signed in when the server last said so. What people chose for a
   * project belongs to their account, also without a connection.
   */
  account?: string | undefined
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

function accountIn(answer: Bytes): string | null | undefined {
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(answer))
    const { account } = routes.getSession.answer.parse(json)
    return account && account.id
  } catch {
    return undefined
  }
}

/**
 * The servers that the person added. The page can only name one of them: it
 * never says to which address something goes.
 */
export function createServers(options: ServersOptions) {
  const { ask } = options
  const stored = jsonFile<KnownServer[]>(
    options.file,
    z.array(
      z.object({
        id: serverIdSchema,
        origin: z.string(),
        account: z.string().optional().catch(undefined),
      })
    ) as unknown as z.ZodType<KnownServer[]>,
    []
  )
  /** How often someone signed in or out, by server. */
  const turns = new Map<ServerId, number>()
  /** The person agreed to it already, but it did not answer. */
  let agreed: string | null = null
  let isAdding = false

  const list = () => stored.get()
  /** Null if nobody is signed in there, or if it is not known who. */
  const accountOf = (server: ServerId) =>
    list().find(({ id }) => id === server)?.account ?? null

  /** Returns whether it is another one. */
  function setAccount(server: ServerId, account: string | null) {
    if (accountOf(server) === account) return false
    const next = list().map(({ id, origin, account: before }) => ({
      id,
      origin,
      account: id === server ? (account ?? undefined) : before,
    }))
    try {
      stored.set(next)
    } catch (error) {
      // It holds until the app ends.
      console.error("Could not remember who is signed in:", error)
    }
    return true
  }

  /** The cookies are those of someone else now, and the server will say whose. */
  function changedAccount(server: ServerId) {
    turns.set(server, (turns.get(server) ?? 0) + 1)
    setAccount(server, null)
    // Also if nobody was known before: whoever comes now is someone else.
    options.onAccount(server, false)
  }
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

  /**
   * A server can keep its files elsewhere, and say where. The person trusts it
   * with that. The address gets no cookies, and leads no further.
   */
  async function askStorage(
    server: ServerId,
    link: string,
    request: Omit<NetRequest, "url">
  ): Promise<NetAnswer> {
    const url = URL.parse(link)
    if (!url || !isLinkFrom(originOf(server), url)) {
      throw new NoAnswer("unreachable", "Not a link that we follow")
    }
    const answer = await ask(null, { ...request, url: url.href })
    // The server allowed it, so this can pass. The page tries again.
    if (answer.status >= 300) {
      throw new NoAnswer("unreachable", `Storage said ${answer.status}`)
    }
    return answer
  }

  /** Nobody checks the hash here, because the page does. */
  async function download(server: ServerId, url: string): Promise<NetAnswer> {
    const file = { method: "GET", isFile: true }
    const answer = await ask(server, { ...file, url, redirect: "answer" })
    return answer.location === undefined
      ? answer
      : askStorage(server, answer.location, file)
  }

  async function upload(
    server: ServerId,
    params: Record<string, string>,
    body: string | Bytes | undefined
  ): Promise<NetAnswer> {
    if (!(body instanceof Uint8Array)) throw new Error("Only bytes")
    try {
      await sendFile(
        clientOf(server),
        {
          params: params as Parameters<Client["uploadFile"]>[0]["params"],
          body,
        },
        (link) => askStorage(server, link, { method: "PUT", body })
      )
      return { status: 204, body: new Uint8Array() }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      const { status, code, message } = error
      const answer = JSON.stringify({ error: { code, message } })
      return { status, body: new TextEncoder().encode(answer) }
    }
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
    if (!isVersion && (!found || found.name === "signInWithProvider")) {
      throw new Error("No such request")
    }
    const turn = turns.get(server)
    // Another answer can say meanwhile that the session is over.
    const before = accountOf(server)
    try {
      const url = origin + (found?.path ?? path)
      const { status, body: answer } =
        found?.name === "downloadFile"
          ? await download(server, url)
          : found?.name === "uploadFile"
            ? await upload(server, found.params, body)
            : await ask(server, {
                method,
                url,
                ...(found?.route.body && { body: body ?? "" }),
                ...(found?.name === "getHistoryParts" && { isHistory: true }),
              })
      const name = found?.name
      if (status < 300) {
        // An answer from before someone signed in is about who was there before.
        if (name === "getSession" && turn === turns.get(server)) {
          const account = accountIn(answer)
          if (account !== undefined && setAccount(server, account)) {
            options.onAccount(server, account === null)
          }
        }
        if (name === "signIn" || name === "signUp") changedAccount(server)
        if (name === "signOut") {
          const account = before ?? accountOf(server)
          changedAccount(server)
          if (account) {
            await options.onSignedOut(server, account).catch(console.error)
          }
          await options.clearSession(server)
        }
      }
      if (name && signsIn.has(name)) await options.storeCookies(server)
      return { status, body: answer }
    } catch (error) {
      // The cookies come before the end of an answer that broke off.
      if (found?.name === "signIn" || found?.name === "signUp") {
        changedAccount(server)
      }
      if (error instanceof NoAnswer) return { problem: error.reason }
      throw error
    }
  }

  return {
    list,
    isRead: stored.isRead,
    originOf,
    clientOf,
    accountOf,
    /** Call it when someone may have signed in with the browser. */
    changedAccount,
    add,
    remove,
    call,
  }
}
export type Servers = ReturnType<typeof createServers>
