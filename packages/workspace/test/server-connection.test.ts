import type { Fetch } from "@unitex/server-api"
import { beforeEach, expect, test, vi } from "vitest"

import { connectToServer, NoAnswer } from "../src/server/connection.ts"

const account = {
  id: "0b0e7a52-6b0f-4c63-9b0a-0d1f3a2b4c5d",
  name: "Ann",
  email: "ann@example.com",
  isAdmin: false,
}
const options = { signUp: "invitation", oidc: null }

beforeEach(() => localStorage.clear())

const json = (body: unknown, status = 200) => Response.json(body, { status })
const version = (min: number, max: number) =>
  json({ product: "unitex", release: "1.0.0", api: { min, max } })

/** A server that answers by path. What it has no answer for cannot be reached. */
const serverWith = (answers: Record<string, () => Response>): Fetch =>
  vi.fn((url: string) => {
    const answer = answers[url]
    return answer
      ? Promise.resolve(answer())
      : Promise.reject(new TypeError("Failed to fetch"))
  }) as unknown as Fetch

async function stateWith(answers: Record<string, () => Response>) {
  const connection = connectToServer({ fetch: serverWith(answers) })
  await vi.waitFor(() =>
    expect(connection.getState().status).not.toBe("checking")
  )
  connection.close()
  return connection.getState()
}

const notFound = () => new Response("Not found", { status: 404 })
const ourPage = () =>
  new Response('<meta name="application-name" content="unitex" />')
/** What a network answers to everything until someone signs in to it. */
const portal = () => new Response("<h1>Welcome to the hotel</h1>")

test.each([
  ["the app's page in place of a version", ourPage],
  ["no such file", notFound],
])("plain files are no server: %s", async (_, answer) => {
  expect(await stateWith({ "/api/version": answer })).toEqual({
    status: "none",
    account: null,
  })
})

test("tells a server that is down from none", async () => {
  const unreachable = { status: "unreachable", account: null }
  expect(await stateWith({})).toEqual(unreachable)
  const badGateway = () => new Response("Bad gateway", { status: 502 })
  expect(await stateWith({ "/api/version": badGateway })).toEqual(unreachable)
  expect(await stateWith({ "/api/version": portal })).toEqual(unreachable)
})

test("a server that someone added is one, whatever answers there", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const origin = "https://a.example"
  const stateOf = async (answer: () => Promise<Response>) => {
    const connection = connectToServer({ origin, fetch: answer, isKnown: true })
    await vi.waitFor(() =>
      expect(connection.getState().status).toBe("unreachable")
    )
    connection.close()
    return connection.getState()
  }
  const unreachable = { status: "unreachable", account: null }
  expect(await stateOf(async () => notFound())).toEqual({
    ...unreachable,
    why: "not-unitex",
  })
  for (const why of ["certificate", "moved"] as const) {
    const fail = () => Promise.reject(new NoAnswer("No", why))
    expect(await stateOf(fail)).toEqual({ ...unreachable, why })
  }
  const silent = () => Promise.reject(new NoAnswer("No"))
  expect(await stateOf(silent)).toEqual(unreachable)
})

test("says which side needs an update", async () => {
  expect(await stateWith({ "/api/version": () => version(2, 3) })).toEqual({
    status: "outdated",
    part: "app",
    account: null,
  })
})

test("notices when the server comes back and when the session ends", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  let signedIn = true
  const answers: Record<string, () => Response> = {}
  const connection = connectToServer({ fetch: serverWith(answers) })
  const status = () => connection.getState().status
  await vi.waitFor(() => expect(status()).toBe("unreachable"))

  answers["/api/version"] = () => version(1, 1)
  answers["/api/v1/sign-in/options"] = () => json(options)
  answers["/api/v1/session"] = () =>
    json({ account: signedIn ? account : null })
  answers["/api/v1/projects"] = () =>
    json({ error: { code: "signed-out", message: "" } }, 401)
  dispatchEvent(new Event("focus"))
  await vi.waitFor(() =>
    expect(connection.getState()).toEqual({ status: "ready", account, options })
  )

  // Being offline for a moment signs nobody out.
  const { "/api/v1/session": session } = answers
  delete answers["/api/v1/session"]
  await connection.refresh()
  expect(connection.getState()).toMatchObject({ account })

  answers["/api/v1/session"] = session!
  signedIn = false
  await expect(connection.client.listProjects()).rejects.toThrow()
  await vi.waitFor(() =>
    expect(connection.getState()).toMatchObject({ account: null })
  )
  connection.close()
})

test("notices that a server has moved, or has another version", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  let answer = () => version(1, 1)
  let fails: Error | null = null
  const send = serverWith({
    "https://a.example/api/version": () => answer(),
    "https://a.example/api/v1/sign-in/options": () => json(options),
    "https://a.example/api/v1/session": () => json({ account }),
  })
  const connection = connectToServer({
    origin: "https://a.example",
    fetch: (url, init) => (fails ? Promise.reject(fails) : send(url, init)),
    isKnown: true,
  })
  const ready = { status: "ready", account, options }
  await vi.waitFor(() => expect(connection.getState()).toEqual(ready))
  for (const why of ["moved", "certificate"] as const) {
    fails = new NoAnswer("No", why)
    await connection.refresh()
    // Their offline copies still open.
    const moved = { status: "unreachable", account, why }
    expect(connection.getState()).toEqual(moved)
    fails = null
    await connection.refresh()
    expect(connection.getState()).toEqual(ready)
  }
  fails = new NoAnswer("Silence")
  await connection.refresh()
  expect(connection.getState()).toEqual(ready)
  connection.close()

  const answers = {
    "/api/version": () => answer(),
    "/api/v1/sign-in/options": () => json(options),
    "/api/v1/session": () => json({ account }),
  }
  const other = connectToServer({ fetch: serverWith(answers) })
  await vi.waitFor(() => expect(other.getState()).toEqual(ready))
  answer = () => version(2, 2)
  answers["/api/v1/session"] = notFound as () => Response
  await other.refresh()
  expect(other.getState()).toEqual({ status: "outdated", part: "app", account })
  other.close()
})

test("remembers who was signed in for when there is no connection", async () => {
  const answers = {
    "/api/version": () => version(1, 1),
    "/api/v1/sign-in/options": () => json(options),
    "/api/v1/session": () => json({ account }),
  }
  expect(await stateWith(answers)).toMatchObject({ status: "ready", account })
  expect(await stateWith({})).toEqual({ status: "unreachable", account })

  // Whatever answers in its place does not hide what is here.
  for (const answer of [portal, notFound, ourPage]) {
    expect(await stateWith({ "/api/version": answer })).toEqual({
      status: "unreachable",
      account,
    })
  }

  // Until the server says that they are not.
  const signedOut = { "/api/v1/session": () => json({ account: null }) }
  await stateWith({ ...answers, ...signedOut })
  expect(await stateWith({})).toEqual({ status: "unreachable", account: null })
})

test("does not wait for an answer that never ends", async () => {
  vi.useFakeTimers()
  try {
    const endless = () => new Response(new ReadableStream())
    const connection = connectToServer({
      fetch: serverWith({ "/api/version": endless }),
    })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(connection.getState().status).toBe("unreachable")
    connection.close()
  } finally {
    vi.useRealTimers()
  }
})

test("asks again after a moment without anyone doing something", async () => {
  vi.useFakeTimers()
  try {
    const answers: Record<string, () => Response> = { "/api/version": portal }
    const connection = connectToServer({ fetch: serverWith(answers) })
    await vi.advanceTimersByTimeAsync(100)
    expect(connection.getState().status).toBe("unreachable")
    answers["/api/version"] = () => version(1, 1)
    answers["/api/v1/sign-in/options"] = () => json(options)
    answers["/api/v1/session"] = () => json({ account })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(connection.getState()).toMatchObject({ status: "ready", account })
    connection.close()
  } finally {
    vi.useRealTimers()
  }
})

test("other windows hear of another account, however it signed in", async () => {
  const others = { ...account, id: crypto.randomUUID(), name: "Ben" }
  let current = account
  const fetch = serverWith({
    "/api/version": () => version(1, 1),
    "/api/v1/sign-in/options": () => json(options),
    "/api/v1/session": () => json({ account: current }),
  })
  const there = connectToServer({ fetch })
  await vi.waitFor(() =>
    expect(there.getState()).toMatchObject({ status: "ready", account })
  )
  // Back from a sign-in provider, the page starts anew.
  current = others
  const here = connectToServer({ fetch })
  await vi.waitFor(() => expect(there.getState().account).toEqual(others))
  here.close()
  there.close()
})

test("signing out holds in other windows at once", async () => {
  const fetch = serverWith({
    "/api/version": () => version(1, 1),
    "/api/v1/sign-in/options": () => json(options),
    "/api/v1/session": () => json({ account }),
  })
  const [here, there] = [connectToServer({ fetch }), connectToServer({ fetch })]
  await vi.waitFor(() => {
    expect(here.getState().account).toEqual(account)
    expect(there.getState().account).toEqual(account)
  })
  const seen: unknown[] = []
  there.subscribe(() => seen.push(there.getState().account))
  here.signedOut()
  await vi.waitFor(() => expect(seen[0]).toBeNull())
  here.close()
  there.close()
})
