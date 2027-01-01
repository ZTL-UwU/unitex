import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { hashContent } from "@unitex/project-model"

import { requests } from "../messages.ts"
import type { ServerId } from "../project-key.ts"
import {
  NoAnswer,
  type Ask,
  type NetAnswer,
  type NetRequest,
} from "./server-answer.ts"
import { createServers } from "./servers.ts"

const project = "0190b6a5-6d5c-7a3e-9b57-0d5a7c1e4f21"
const a = "https://a.example"
const b = "https://b.example"

let home: string
/** What each address answers. An error is thrown. */
let answers: Record<string, unknown>
/** Comes before `answers`, for one exact address. */
let plain: (url: string) => NetAnswer | null
/** Everything that was sent, and with whose cookies. */
let sent: { server: ServerId | null; request: NetRequest }[]
const askToAdd = vi.fn<(origin: string) => Promise<boolean>>()
const storeCookies = vi.fn<(server: ServerId) => Promise<void>>()
const clearSession = vi.fn<(server: ServerId) => Promise<void>>()
const onAccount = vi.fn<(server: ServerId, hasEnded: boolean) => void>()
const onSignedOut =
  vi.fn<(server: ServerId, account: string) => Promise<unknown>>()

const ask: Ask = async (server, request) => {
  sent.push({ server, request })
  const exact = plain(request.url)
  if (exact) return exact
  const { origin, pathname } = new URL(request.url)
  const answer =
    (await answers[`${origin}${pathname}`]) ?? (await answers[origin])
  if (answer instanceof Error) throw answer
  if (answer === undefined) throw new NoAnswer("unreachable", "Nobody there")
  if (answer instanceof URL) {
    if (request.redirect !== "answer") throw new NoAnswer("moved", "Redirected")
    return { status: 302, body: new Uint8Array(), location: answer.href }
  }
  const text = typeof answer === "string" ? answer : JSON.stringify(answer)
  return { status: 200, body: new TextEncoder().encode(text) }
}
const unitex = (min = 1, max = min) => ({
  product: "unitex",
  release: "1",
  api: { min, max },
})
const create = () =>
  createServers({
    file: join(home, "servers.json"),
    ...{ ask, askToAdd, storeCookies, clearSession, onAccount, onSignedOut },
  })
async function added(servers: ReturnType<typeof create>, address: string) {
  const result = await servers.add(address)
  if (!result || "problem" in result) throw new Error(JSON.stringify(result))
  return result.server.id
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  home = mkdtempSync(join(tmpdir(), "unitex-servers-"))
  answers = { [a]: unitex(), [b]: unitex() }
  plain = () => null
  sent = []
  askToAdd.mockReset().mockResolvedValue(true)
  storeCookies.mockReset().mockResolvedValue()
  clearSession.mockReset().mockResolvedValue()
  onAccount.mockReset()
  onSignedOut.mockReset().mockResolvedValue(undefined)
})
afterEach(() => rmSync(home, { recursive: true }))

test("remembers a server under an ID of its own", async () => {
  const servers = create()
  expect(servers.isRead).toBe(true)
  const id = await added(servers, "a.example")
  expect(await added(servers, "https://a.example/sign-in")).toBe(id)
  expect(await added(servers, b)).not.toBe(id)
  // Once for each, and not again for one that is there.
  expect(askToAdd.mock.calls).toEqual([[a], [b]])
  expect(create().list()).toEqual(servers.list())
  expect(servers.list().map(({ origin }) => origin)).toEqual([a, b])
})

test("asks no server before the person agrees", async () => {
  askToAdd.mockResolvedValue(false)
  const servers = create()
  expect(await servers.add(a)).toBeNull()
  expect(await servers.add("http://papers.example")).toEqual({
    problem: "insecure",
  })
  expect(sent).toEqual([])
  expect(servers.list()).toEqual([])
})

test.each([
  [undefined, { problem: "unreachable" }],
  [new NoAnswer("certificate", "Expired"), { problem: "certificate" }],
  [
    new NoAnswer("moved", "Redirected", "https://other.example/x?y"),
    { problem: "moved", to: "https://other.example" },
  ],
  ["<html>A router</html>", { problem: "not-unitex" }],
  [{ product: "other" }, { problem: "not-unitex" }],
  [unitex(2, 3), { problem: "app-outdated" }],
  [{ ...unitex(), api: { min: 0, max: 0 } }, { problem: "not-unitex" }],
])("says why a server cannot be added: %#", async (answer, expected) => {
  answers = { [a]: answer }
  const servers = create()
  const result = await servers.add(a)
  expect(result).toEqual(expected)
  expect(requests.addServer.output.parse(result)).toEqual(expected)
  expect(create().list()).toEqual([])
  // Nothing of the person went there.
  expect(sent.every(({ server }) => server === null)).toBe(true)
  // Trying again does not ask again, but another address does.
  await servers.add(a)
  expect(askToAdd).toHaveBeenCalledTimes(1)
  await servers.add(b)
  expect(askToAdd).toHaveBeenCalledTimes(2)
})

test("sends a request only to the server that it names", async () => {
  const servers = create()
  const [first, second] = [await added(servers, a), await added(servers, b)]
  sent = []
  const call = (server: ServerId, method: string, path: string, body = "{}") =>
    servers.call({ server, method, path, body })
  const path = `/api/v1/projects/${project}`
  await call(first, "GET", path)
  await call(second, "PATCH", path, `{"name":"B"}`)
  expect(sent).toEqual([
    { server: first, request: { method: "GET", url: a + path } },
    {
      server: second,
      request: { method: "PATCH", url: b + path, body: `{"name":"B"}` },
    },
  ])
  const other = crypto.randomUUID() as string as ServerId
  await expect(call(other, "GET", path)).rejects.toThrow("No such server")
})

test.each([
  ["GET", "//b.example/api/v1/session"],
  ["GET", "@b.example/api/v1/session"],
  ["GET", ".b.example/api/v1/session"],
  ["GET", "https://b.example/api/v1/session"],
  ["GET", "/api/v1/../../admin"],
  ["GET", `/api/v1/projects/${project}/sync`],
  ["GET", "/"],
  ["POST", "/api/version"],
  ["POST", "/api/v1/sign-in/oidc"],
  ["POST", "/api/v1/sign-in/google"],
])("makes no request but those of the API: %s %s", async (method, path) => {
  const servers = create()
  const server = await added(servers, a)
  sent = []
  await expect(
    servers.call({ server, method, path, body: "{}" })
  ).rejects.toThrow("No such request")
  expect(sent).toEqual([])
})

test("keeps cookies after signing in, and deletes them after signing out", async () => {
  const servers = create()
  const server = await added(servers, a)
  const post = (path: string) =>
    servers.call({ server, method: "POST", path: `/api/v1${path}`, body: "{}" })
  await post("/sign-in")
  expect(storeCookies).toHaveBeenCalledWith(server)
  expect(clearSession).not.toHaveBeenCalled()
  answers = {}
  expect(await post("/sign-out")).toEqual({ problem: "unreachable" })
  expect(clearSession).not.toHaveBeenCalled()
  answers = { [a]: "{}" }
  await post("/sign-out")
  expect(clearSession).toHaveBeenCalledWith(server)
})

test("removes a server that cannot be reached, and leaves the others", async () => {
  const servers = create()
  const [first, second] = [await added(servers, a), await added(servers, b)]
  answers = {}
  await servers.remove(first)
  expect(clearSession.mock.calls).toEqual([[first]])
  expect(create().list()).toEqual([{ id: second, origin: b }])
  await expect(
    servers.call({ server: first, method: "GET", path: "/api/v1/session" })
  ).rejects.toThrow("No such server")
})

/** What the server says when it is asked who is signed in. */
const session = (id: string | null) => ({
  account: id && { id, name: "A", email: "a@b.example", isAdmin: false },
})
const [ann, ben] = [crypto.randomUUID(), crypto.randomUUID()]

test("knows whose session it is, also after a restart without the server", async () => {
  const servers = create()
  const server = await added(servers, a)
  const call = (method: string, path: string) =>
    servers.call({ server, method, path: `/api/v1${path}`, body: "{}" })
  const who = (id: string | null) => {
    answers = { [a]: "{}", [`${a}/api/v1/session`]: session(id) }
    return call("GET", "/session")
  }
  expect(servers.accountOf(server)).toBeNull()
  await who(ann)
  await who(ann)
  expect(servers.accountOf(server)).toBe(ann)
  expect(onAccount.mock.calls).toEqual([[server, false]])
  expect(create().accountOf(server)).toBe(ann)

  // Without an answer, or with nonsense, it is still hers.
  answers = {}
  await call("GET", "/session")
  answers = { [a]: { account: { id: "../.." } } }
  await call("GET", "/session")
  expect(servers.accountOf(server)).toBe(ann)

  // From the moment that someone else signs in, it is not.
  answers = { [a]: "{}" }
  await call("POST", "/sign-in")
  expect(servers.accountOf(server)).toBeNull()
  expect(create().accountOf(server)).toBeNull()
  await who(ben)
  expect(servers.accountOf(server)).toBe(ben)
  // Also if nobody knows whether it worked.
  answers = {}
  await call("POST", "/sign-in")
  expect(servers.accountOf(server)).toBeNull()
  // Each time that someone can have signed in, and not only the first.
  onAccount.mockReset()
  await call("POST", "/sign-in")
  expect(onAccount.mock.calls).toEqual([[server, false]])

  await who(ben)
  await call("POST", "/sign-out")
  expect(servers.accountOf(server)).toBeNull()
  expect(onSignedOut.mock.calls).toEqual([[server, ben]])
  // One that ended by itself is not signed out.
  await who(ann)
  onAccount.mockReset()
  await who(null)
  expect(onAccount.mock.calls).toEqual([[server, true]])
  expect(servers.accountOf(server)).toBeNull()
  expect(onSignedOut).toHaveBeenCalledTimes(1)
})

test("a late answer says nothing about who signed in since", async () => {
  const servers = create()
  const server = await added(servers, a)
  let say!: (answer: unknown) => void
  answers = {
    [a]: "{}",
    [`${a}/api/v1/session`]: new Promise((resolve) => (say = resolve)),
  }
  const path = "/api/v1/session"
  const late = servers.call({ server, method: "GET", path })
  await servers.call({
    ...{ server, method: "POST", path: "/api/v1/sign-in", body: "{}" },
  })
  say(session(ann))
  await late
  expect(servers.accountOf(server)).toBeNull()
})

test("signing out ends what the person chose, also if the session ends meanwhile", async () => {
  const servers = create()
  const server = await added(servers, a)
  const call = (method: string, path: string) =>
    servers.call({ server, method, path: `/api/v1${path}` })
  answers = { [`${a}/api/v1/session`]: session(ann) }
  await call("GET", "/session")
  let say!: (answer: unknown) => void
  answers = {
    [`${a}/api/v1/session`]: session(null),
    [`${a}/api/v1/sign-out`]: new Promise((resolve) => (say = resolve)),
  }
  const signingOut = call("POST", "/sign-out")
  await call("GET", "/session")
  expect(servers.accountOf(server)).toBeNull()
  say({})
  await signingOut
  expect(onSignedOut.mock.calls).toEqual([[server, ann]])
})

test("only a file may be long and take long", async () => {
  const servers = create()
  const server = await added(servers, a)
  sent = []
  const files = `/api/v1/projects/${project}/files`
  await servers.call({ server, method: "GET", path: `/api/v1/projects` })
  const path = `${files}/${"0".repeat(64)}`
  await servers.call({ server, method: "GET", path })
  expect(sent.map(({ request }) => request.isFile)).toEqual([undefined, true])
})

test("asks about one server at a time", async () => {
  let agree!: (isAgreed: boolean) => void
  askToAdd.mockReturnValue(new Promise((resolve) => (agree = resolve)))
  const servers = create()
  const first = servers.add(a)
  expect(await servers.add(b)).toBeNull()
  expect(askToAdd).toHaveBeenCalledTimes(1)
  agree(true)
  expect(await first).toMatchObject({ server: { origin: a } })
  expect(servers.list()).toHaveLength(1)
})

test("a damaged list names no server", () => {
  writeFileSync(
    join(home, "servers.json"),
    JSON.stringify([{ id: "../..", origin: a }])
  )
  const servers = create()
  expect(servers.list()).toEqual([])
  // So nothing is deleted because its server is not in the list. Nor at the
  // next start, when the damaged file has another name.
  expect(servers.isRead).toBe(false)
  expect(create().isRead).toBe(false)
})

test("gets a file from where a trusted server keeps it", async () => {
  const servers = create()
  const server = await added(servers, a)
  const hash = await hashContent(new TextEncoder().encode("file"))
  const path = `/api/v1/projects/${project}/files/${hash}`
  const get = async () => {
    sent = []
    const answer = await servers.call({ server, method: "GET", path })
    if ("problem" in answer) return answer
    const from = sent.at(-1)!
    return [new TextDecoder().decode(answer.body), from.request.url]
  }
  const link = "https://files.example/x?signed"

  // One that keeps its files itself.
  answers = { [a]: "file" }
  expect(await get()).toEqual(["file", `${a}${path}?direct=1`])

  answers = { [a]: new URL(link), "https://files.example": "file" }
  expect(await get()).toEqual(["file", link])
  // The cookies are for the server only, and nothing leads further.
  expect(sent.map(({ server }) => server)).toEqual([server, null])
  expect(sent[1]!.request.redirect).toBeUndefined()
  expect(sent[1]!.request.answerMs).toBe(10_000)

  // Nothing else is followed.
  const session = { server, method: "GET", path: "/api/v1/session" }
  expect(await servers.call(session)).toEqual({ problem: "moved" })
})

test.each([
  ["nobody answers", "https://files.example/x", undefined, 3],
  ["it leads on", "https://files.example/x", new URL(b), 3],
  ["it is another file", "https://files.example/x", "changed", 3],
  ["others could read it", "http://files.example/x", "file", 2],
  ["it is no website", "file:///etc/passwd", "file", 2],
])("the server sends a file itself if %s", async (_, link, there, requests) => {
  const servers = create()
  const server = await added(servers, a)
  const hash = await hashContent(new TextEncoder().encode("file"))
  const path = `/api/v1/projects/${project}/files/${hash}`
  const file = { status: 200, body: new TextEncoder().encode("file") }
  answers = { [a]: new URL(link), [new URL(link).origin]: there }
  plain = (url) => (url === a + path ? file : null)
  sent = []
  const get = () => servers.call({ server, method: "GET", path })
  expect(await get()).toEqual(file)
  expect(sent).toHaveLength(requests)
  // It does not try again for a while.
  expect(await get()).toEqual(file)
  expect(sent).toHaveLength(requests + 1)
})

test("asks a server for nothing once it is removed", async () => {
  const servers = create()
  const server = await added(servers, a)
  const path = `/api/v1/projects/${project}/files/${"a".repeat(64)}`
  let giveUp = (_: Error) => {}
  answers = {
    [a]: new URL("https://files.example/x"),
    "https://files.example": new Promise((resolve) => (giveUp = resolve)),
  }
  const result = servers.call({ server, method: "GET", path })
  await vi.waitFor(() => expect(sent.at(-1)!.server).toBeNull())
  await servers.remove(server)
  const before = sent.length
  giveUp(new NoAnswer("unreachable", "Silence"))
  expect(await result).toEqual({ problem: "unreachable" })
  expect(sent).toHaveLength(before)
})
