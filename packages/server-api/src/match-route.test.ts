import { expect, test } from "vitest"

import { createClient } from "./client.ts"
import { matchRoute } from "./match-route.ts"
import { routes, type RouteName } from "./routes.ts"

const id = "0190b6a5-6d5c-7a3e-9b57-0d5a7c1e4f21"
const hash = "a".repeat(64)
const params = {
  provider: "oidc",
  user: id,
  project: id,
  invitation: id,
  version: id,
  after: "0",
  hash,
}

test("finds the route of every request that the client makes", async () => {
  const seen: Record<string, string> = {}
  let name = ""
  const client = createClient({
    fetch: (url, { method }) => {
      const found = matchRoute(method, url)
      expect(found?.path).toBe(url)
      seen[name] = found?.name ?? "none"
      return Promise.reject(new TypeError("Only looking"))
    },
  })
  for (name of Object.keys(routes)) {
    const call = client[name as RouteName] as (
      input: object
    ) => Promise<unknown>
    await call({ params, body: {} }).catch(() => {})
  }
  expect(seen).toEqual(
    Object.fromEntries(Object.keys(routes).map((name) => [name, name]))
  )
})

test.each([
  ["GET", "/api/v1/projects/../session"],
  ["GET", `/api/v1/projects/${id}/files/%2e%2e`],
  ["GET", `/api/v1/projects/${id}?as=someone`],
  ["GET", `/api/v1/projects/${id}#x`],
  ["GET", "/api/v1/session/"],
  ["GET", "/api/v1//session"],
  ["POST", "/api/v1/session"],
  ["get", "/api/v1/session"],
  ["GET", "/api/version"],
  ["GET", "/api/v1/sign-in/oidc/callback"],
  ["POST", "/api/v1/sign-in/unknown"],
  ["GET", "https://other.example/api/v1/session"],
  ["GET", "//other.example/api/v1/session"],
  ["GET", ""],
])("lets nothing else through: %s %s", (method, path) => {
  expect(matchRoute(method, path)).toBeNull()
})
