import type { Fetch } from "@unitex/server-api"
import { expect, test, vi } from "vitest"

import { connectToServer } from "../src/server/connection.ts"

const account = {
  id: "0b0e7a52-6b0f-4c63-9b0a-0d1f3a2b4c5d",
  name: "Ann",
  email: "ann@example.com",
  isAdmin: false,
}
const options = { signUp: "invitation", oidc: null }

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

test.each([
  ["a page in place of a version", () => new Response("<!doctype html>")],
  ["no such file", () => new Response("Not found", { status: 404 })],
])("plain files are no server: %s", async (_, answer) => {
  expect(await stateWith({ "/api/version": answer })).toEqual({
    status: "none",
  })
})

test("tells a server that is down from none", async () => {
  expect(await stateWith({})).toEqual({ status: "unreachable" })
  const badGateway = () => new Response("Bad gateway", { status: 502 })
  expect(await stateWith({ "/api/version": badGateway })).toEqual({
    status: "unreachable",
  })
})

test("says which side needs an update", async () => {
  expect(await stateWith({ "/api/version": () => version(2, 3) })).toEqual({
    status: "outdated",
    part: "app",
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
