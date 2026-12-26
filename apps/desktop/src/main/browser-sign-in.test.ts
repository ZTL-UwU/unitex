import { get } from "node:http"

import { ApiError, readStateOfApp, type Client } from "@unitex/server-api"
import { beforeEach, expect, test, vi } from "vitest"

import { serverIdSchema } from "../project-key.ts"
import { createBrowserSignIn } from "./browser-sign-in.ts"
import { NoAnswer, type Ask } from "./server-answer.ts"

const server = serverIdSchema.parse(crypto.randomUUID())
const input = { server, provider: "oidc" } as const
const origin = "https://a.example"
const provider = "https://login.example/authorize?client_id=1&state=secret"

const begin = vi.fn<Client["signInWithProvider"]>()
const ask = vi.fn<Ask>()
const openLink = vi.fn<(address: string) => Promise<boolean>>()
const storeCookies = vi.fn(() => Promise.resolve())
const changedAccount = vi.fn()
const showWindow = vi.fn()
const create = () =>
  createBrowserSignIn({
    ...{ ask, openLink, changedAccount, storeCookies, showWindow },
    originOf: () => origin,
    clientOf: () => ({ signInWithProvider: begin }) as unknown as Client,
  })

const visit = (url: string, host?: string) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const request = get(url, { headers: host ? { host } : {} }, (response) => {
      let text = ""
      response.on("data", (chunk) => (text += String(chunk)))
      response.on("end", () => resolve({ status: response.statusCode!, text }))
    })
    request.on("error", reject)
  })
/** Where the server sends the browser, and what else could come there. */
function appIn(address: string) {
  const state = new URL(address).searchParams.get("state")!
  const { port, state: own } = readStateOfApp(state)!
  return { home: `http://127.0.0.1:${port}/`, own, port }
}

beforeEach(() => {
  begin.mockReset().mockResolvedValue({ url: provider })
  ask.mockReset().mockResolvedValue({
    status: 302,
    body: new Uint8Array(),
    location: `${origin}/`,
  })
  openLink.mockReset()
  changedAccount.mockClear()
  storeCookies.mockClear()
  showWindow.mockClear()
})

test("takes the provider's answer from the browser to the server", async () => {
  openLink.mockImplementation(async (address) => {
    const { home, own, port } = appIn(address)
    expect(own).toBe("secret")
    expect(new URL(address).searchParams.get("client_id")).toBe("1")
    // Of a website, of another program, or for another sign-in.
    expect((await visit(`${home}?state=wrong&code=2`)).status).toBe(404)
    expect((await visit(home)).status).toBe(404)
    expect((await visit(`${home}x?state=secret&code=2`)).status).toBe(404)
    const rebound = await visit(`${home}?state=secret&code=2`, `evil:${port}`)
    expect(rebound.status).toBe(404)
    expect(ask).not.toHaveBeenCalled()
    const { status, text } = await visit(`${home}?code=1&state=secret`)
    expect(status).toBe(200)
    expect(text).toContain("Go back to unitex")
    expect(text).not.toContain("secret")
    return true
  })
  const result = await create().signIn({ ...input, invitation: "token" })
  expect(result).toEqual({ error: null })
  expect(begin.mock.calls[0]![0].body).toMatchObject({ invitation: "token" })
  expect(ask).toHaveBeenCalledExactlyOnceWith(
    server,
    expect.objectContaining({
      url: `${origin}/api/v1/auth/callback/oidc?code=1&state=secret`,
      redirect: "answer",
    })
  )
  expect(changedAccount).toHaveBeenCalledExactlyOnceWith(server)
  expect(storeCookies).toHaveBeenCalledWith(server)
  expect(showWindow).toHaveBeenCalled()
})

test("says what the provider or the server refused", async () => {
  openLink.mockImplementation(async (address) => {
    const { home } = appIn(address)
    await visit(`${home}?error=access_denied&state=secret`)
    return true
  })
  ask.mockResolvedValue({
    status: 302,
    body: new Uint8Array(),
    location: `${origin}/?error=access_denied`,
  })
  const { signIn } = create()
  expect(await signIn(input)).toEqual({ error: "access_denied" })

  begin.mockRejectedValue(new ApiError(403, "invitation-needed", "Ask"))
  expect(await signIn(input)).toEqual({
    refused: { status: 403, code: "invitation-needed", message: "Ask" },
  })
})

test("someone else can be signed in although the server's answer broke off", async () => {
  openLink.mockImplementation(async (address) => {
    await visit(`${appIn(address).home}?code=1&state=secret`)
    return true
  })
  ask.mockRejectedValue(new NoAnswer("unreachable", "Broken off"))
  const { signIn } = create()
  expect(await signIn(input)).toEqual({ problem: "unreachable" })
  expect(changedAccount).toHaveBeenCalledExactlyOnceWith(server)

  // Nothing was sent, so nothing changed.
  openLink.mockResolvedValue(false)
  await signIn(input)
  expect(changedAccount).toHaveBeenCalledTimes(1)
})

test("ends when the person does not want it, and closes the port", async () => {
  let home = ""
  openLink.mockImplementation(async (address) => {
    home = appIn(address).home
    return true
  })
  const { signIn, cancel } = create()
  const first = signIn(input)
  await vi.waitFor(() => expect(home).not.toBe(""))
  cancel()
  expect(await first).toEqual({ isCancelled: true })
  await expect(visit(home)).rejects.toThrow("ECONNREFUSED")

  // They say no in the question before the browser opens.
  openLink.mockResolvedValue(false)
  expect(await signIn(input)).toEqual({ isCancelled: true })
  expect(ask).not.toHaveBeenCalled()
})

test("does not open the browser after it was cancelled", async () => {
  const { signIn, cancel } = create()
  begin.mockImplementation(async () => {
    cancel(serverIdSchema.parse(crypto.randomUUID()))
    return { url: provider }
  })
  openLink.mockResolvedValue(false)
  await signIn(input)
  expect(openLink).toHaveBeenCalledTimes(1)
  // The server answers just as the person changes their mind.
  begin.mockImplementation(async () => {
    cancel(server)
    return { url: provider }
  })
  expect(await signIn(input)).toEqual({ isCancelled: true })
  expect(openLink).toHaveBeenCalledTimes(1)
})

test("takes only one answer", async () => {
  openLink.mockImplementation(async (address) => {
    const { home } = appIn(address)
    const both = [1, 2].map((code) =>
      visit(`${home}?code=${code}&state=secret`).then(
        ({ status }) => status,
        () => 404
      )
    )
    expect((await Promise.all(both)).sort()).toEqual([200, 404])
    return true
  })
  expect(await create().signIn(input)).toEqual({ error: null })
  expect(ask).toHaveBeenCalledTimes(1)
})

test.each([
  "http://login.example/?state=secret",
  "file:///etc/passwd?state=secret",
  "https://login.example/",
])("does not open %s for a server", async (url) => {
  begin.mockResolvedValue({ url })
  expect(await create().signIn(input)).toEqual({
    error: "provider-unavailable",
  })
  expect(openLink).not.toHaveBeenCalled()
})
