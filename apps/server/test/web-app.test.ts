import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { once } from "node:events"
import { request, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { text } from "node:stream/consumers"

import { serve } from "@hono/node-server"
import { checkServer } from "@unitex/server-api"
import { afterAll, beforeAll, expect, test } from "vitest"

import { startServer, type TestServer } from "./server.ts"

// Over a real connection, because the library that connects Node's requests to
// the app has a part in all of this.
let server: TestServer
let http: ReturnType<typeof serve>
let origin: string
let folder: string

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "unitex-web-"))
  mkdirSync(join(folder, "web/assets"), { recursive: true })
  writeFileSync(join(folder, "private.txt"), "outside")
  writeFileSync(join(folder, "web/index.html"), "<title>unitex</title>")
  for (const name of [
    "index-Ab1",
    "typst-worker-Ab1",
    "texyon-worker-Ab1",
    "texyon-engine-worker-Ab1",
    "rtex-worker-Ab1",
    "tex-worker-Ab1",
  ]) {
    writeFileSync(join(folder, `web/assets/${name}.js`), "run()")
  }
  server = await startServer({ webFolder: join(folder, "web") })
  http = serve({ fetch: server.app.fetch, hostname: "127.0.0.1", port: 0 })
  await once(http, "listening")
  origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise((resolve) => http.close(resolve))
  await server.close()
  rmSync(folder, { recursive: true })
})

const open = (path: string, accept = "text/html") =>
  fetch(origin + path, { headers: { accept } })
const policyOf = async (path: string) =>
  (await open(path)).headers.get("content-security-policy")!

test("each script gets the policy that it needs, and no other", async () => {
  expect(await policyOf("/")).toMatch(/script-src 'self' 'wasm-unsafe-eval';/)
  expect(await policyOf("/")).toMatch(/frame-ancestors 'none'/)
  expect(await policyOf("/")).toContain(
    "connect-src 'self' https://packages.typst.org/preview/ https://cdn.jsdelivr.net/gh/notofonts/"
  )
  expect(await policyOf("/assets/index-Ab1.js")).toBe(await policyOf("/"))
  expect(await policyOf("/assets/typst-worker-Ab1.js")).toMatch(/'unsafe-eval'/)
  expect(await policyOf("/assets/texyon-worker-Ab1.js")).toContain(
    "connect-src https://unitex.test/assets/ https://bundles.texyon.org/texlive2026.ttb;"
  )
  for (const name of ["rtex", "tex"]) {
    const policy = await policyOf(`/assets/${name}-worker-Ab1.js`)
    expect(policy).toContain(
      " https://unitex.test/assets/ https://unitex.test/api/v1/texlive/;"
    )
    expect(policy).toContain("script-src 'wasm-unsafe-eval';")
  }
})

test("browsers ask again for workers, whose policy can change", async () => {
  for (const name of ["typst", "texyon", "texyon-engine", "tex"]) {
    const { headers } = await open(`/assets/${name}-worker-Ab1.js`)
    expect([name, headers.get("cache-control")]).toEqual([name, "no-cache"])
  }
  const path = "/assets/rtex-worker-Ab1.js"
  const first = await open(path)
  expect(first.headers.get("cache-control")).toBe("no-cache")
  const etag = first.headers.get("etag")!
  const ask = (tag: string) =>
    fetch(origin + path, { headers: { "if-none-match": tag } })
  const same = await ask(etag)
  expect([same.status, await same.text()]).toEqual([304, ""])
  expect(same.headers.get("content-security-policy")).toBe(await policyOf(path))
  expect((await ask('W/"other"')).status).toBe(200)

  const script = await open("/assets/index-Ab1.js")
  expect(script.headers.get("cache-control")).toContain("immutable")
  const gone = await open("/assets/rtex-worker-Ab2.js")
  expect([gone.status, gone.headers.get("etag")]).toEqual([404, null])
})

test("addresses in the app get its page, and missing files do not", async () => {
  const deep = await open("/projects/1?file=main.tex")
  expect([deep.status, await deep.text()]).toEqual([
    200,
    "<title>unitex</title>",
  ])
  // A page kept by a browser would ask for scripts that are gone after an update.
  expect(deep.headers.get("cache-control")).toBe("no-cache")

  for (const [path, accept] of [
    ["/assets/index-Old.js", "text/html"],
    ["/missing-0.4.2.tar.gz", "*/*"],
    ["/api/v1/nothing", "text/html"],
    ["/api/v2/projects", "text/html"],
  ] as const) {
    const response = await open(path, accept)
    expect([path, response.status]).toEqual([path, 404])
    expect(await response.text()).not.toContain("<title>")
  }
})

test("nothing outside the folder is served", async () => {
  // `fetch` would tidy up the first two before sending them.
  for (const path of [
    "/../private.txt",
    "/assets/../../private.txt",
    "/..%2fprivate.txt",
    "/%2e%2e/private.txt",
  ]) {
    const [response] = (await once(
      request(origin, { path }).end(),
      "response"
    )) as [IncomingMessage]
    expect(await text(response)).not.toContain("outside")
  }
})

test("any app can ask for the version", async () => {
  expect(await checkServer({ origin })).toEqual({ ok: true, version: 1 })
})
