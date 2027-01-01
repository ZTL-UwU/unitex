import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test, vi } from "vitest"

import { offline } from "./offline.ts"

const ourPage = readFileSync(join(import.meta.dirname, "../index.html"), "utf8")
const script = "/assets/app-1.js"
const engine = "/assets/engine-1.wasm"

/** The service worker that a build with these files gets. */
function workerOf(page: string, files: string[]): string {
  const { generateBundle } = offline((file) => {
    const engine = /assets\/(rtex|tex|texyon)-(worker|driver)-/.exec(file)
    if (engine)
      return [`../../packages/compiler-${engine[1]}/src/${engine[2]}.ts`]
    return file.includes("/bibtex-") ? ["../../packages/bibtex/src/a.ts"] : []
  })
  if (typeof generateBundle !== "object") throw new Error("No such hook")
  const bundle = Object.fromEntries(
    files.map((path) => [
      path.slice(1),
      { type: "asset", source: "", originalFileNames: [] },
    ])
  )
  const emitFile = vi.fn()
  ;(generateBundle.handler as (...args: unknown[]) => void).call(
    { emitFile },
    {},
    { ...bundle, "index.html": { type: "asset", source: page } }
  )
  return (emitFile.mock.calls[0]![0] as { source: string }).source
}

/** The parts of the Cache API that the service worker uses. */
function fakeCaches() {
  type Key = string | { url: string }
  const all = new Map<string, Map<string, Response>>()
  const state = { isFull: false }
  const urlOf = (key: Key) =>
    new URL(typeof key === "string" ? key : key.url, "https://unitex.example")
      .href
  const open = (name: string) => {
    const entries = all.get(name) ?? new Map<string, Response>()
    all.set(name, entries)
    return {
      match: async (key: Key) => entries.get(urlOf(key))?.clone(),
      put: async (key: Key, answer: Response) => {
        if (state.isFull) throw new DOMException("No", "QuotaExceededError")
        entries.set(urlOf(key), answer)
      },
      keys: async () => [...entries.keys()].map((url) => ({ url })),
    }
  }
  return {
    state,
    open: async (name: string) => open(name),
    keys: async () => [...all.keys()],
    delete: async (name: string) => all.delete(name),
    match: async (key: Key) => {
      for (const name of all.keys()) {
        const found = await open(name).match(key)
        if (found) return found
      }
      return undefined
    },
  }
}

type Fetch = (path: string) => Response

const types: Record<string, string> = {
  js: "text/javascript",
  wasm: "application/wasm",
  html: "text/html",
}
const answer = (path: string, body: string) =>
  new Response(body, {
    headers: { "content-type": types[path.split(".").at(-1)!]! },
  })
/** What a network answers to everything until someone signs in to it. */
const portal: Fetch = () => answer("sign-in.html", "<h1>Welcome</h1>")

/** Runs a service worker in a browser with these caches. */
function run(source: string, caches: object, network: { fetch: Fetch }) {
  const listeners = new Map<string, (event: object) => void>()
  const self = {
    location: { origin: "https://unitex.example" },
    clients: { claim: async () => {} },
    skipWaiting: vi.fn(),
    addEventListener: (type: string, listener: (event: object) => void) =>
      listeners.set(type, listener),
  }
  const fetch = async (request: string | { url: string }) =>
    network.fetch(
      new URL(
        typeof request === "string" ? request : request.url,
        self.location.origin
      ).pathname
    )
  // It is a script and no module.

  new Function("self", "caches", "fetch", source)(self, caches, fetch)
  const send = async (type: string, event: object = {}) => {
    const work: Promise<unknown>[] = []
    let response: Promise<Response> | undefined
    listeners.get(type)!({
      ...event,
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
      respondWith: (promise: Promise<Response>) => (response = promise),
    })
    const answered = await response
    await Promise.all(work)
    return answered
  }
  return {
    self,
    install: () => send("install"),
    activate: () => send("activate"),
    get: async (path: string, mode = "cors") => {
      const url = `https://unitex.example${path}`
      const answered = await send("fetch", {
        request: { url, mode, method: "GET" },
      })
      return answered!.text()
    },
  }
}

const serve =
  (page: string): Fetch =>
  (path) =>
    path === "/index.html" ? answer(path, page) : answer(path, `of ${path}`)

test("keeps no page of a network in place of a file or of the app", async () => {
  const caches = fakeCaches()
  const source = workerOf(ourPage, [script, engine])
  await expect(
    run(source, caches, { fetch: portal }).install()
  ).rejects.toThrow()
  const onlyPage: Fetch = (path) =>
    path === "/index.html" ? portal(path) : serve(ourPage)(path)
  await expect(
    run(source, caches, { fetch: onlyPage }).install()
  ).rejects.toThrow()

  // What broke off leaves nothing behind.
  expect(await caches.keys()).toEqual([])

  const network = { fetch: serve(ourPage) }
  const worker = run(source, caches, network)
  await worker.install()
  await worker.activate()
  network.fetch = portal
  expect(await worker.get(engine)).toContain("Welcome")
  network.fetch = serve(ourPage)
  expect(await worker.get(engine)).toBe(`of ${engine}`)
  network.fetch = () => new Response("Down", { status: 502 })
  expect(await worker.get(engine)).toBe(`of ${engine}`)
  expect(await worker.get("/projects/1", "navigate")).toBe(ourPage)
})

test("a new version leaves the files of the old one until it takes over", async () => {
  const caches = fakeCaches()
  const network = { fetch: serve(ourPage) }
  const old = run(workerOf(ourPage, [script, engine]), caches, network)
  await old.install()
  await old.activate()
  await old.get(engine)

  // Only the page and one script are new, and the server has nothing else.
  const newPage = ourPage.replace("</head>", "<!-- new --></head>")
  const newScript = "/assets/app-2.js"
  network.fetch = (path) =>
    path === script
      ? new Response("Not found", { status: 404 })
      : serve(newPage)(path)
  const next = run(workerOf(newPage, [newScript, engine]), caches, network)
  await next.install()
  expect(next.self.skipWaiting).not.toHaveBeenCalled()
  expect(await old.get(script)).toBe(`of ${script}`)

  await next.activate()
  network.fetch = () => new Response("Down", { status: 502 })
  expect(await next.get("/", "navigate")).toBe(newPage)
  expect(await next.get(engine)).toBe(`of ${engine}`)
  expect(await caches.match(script)).toBeUndefined()
})

test("the files of the old version go even if there is no space", async () => {
  const caches = fakeCaches()
  const network = { fetch: serve(ourPage) }
  const old = run(workerOf(ourPage, [script, engine]), caches, network)
  await old.install()
  await old.activate()
  await old.get(engine)
  const newPage = ourPage.replace("</head>", "<!-- new --></head>")
  network.fetch = serve(newPage)
  const next = run(workerOf(newPage, [script, engine]), caches, network)
  await next.install()
  caches.state.isFull = true
  await next.activate()
  expect(await caches.keys()).toHaveLength(1)
  network.fetch = () => new Response("Down", { status: 502 })
  expect(await next.get("/", "navigate")).toBe(newPage)
})

test("a build with another page is another version", () => {
  const other = ourPage.replace("</head>", "<!-- other --></head>")
  expect(workerOf(other, [script])).not.toBe(workerOf(ourPage, [script]))
})

test.each(["rtex", "tex", "texyon"])(
  "keeps the %s worker only after use",
  async (name) => {
    const path = `/assets/${name}-worker-1.js`
    const caches = fakeCaches()
    const network = { fetch: serve(ourPage) }
    const worker = run(workerOf(ourPage, [script, path]), caches, network)
    await worker.install()
    await worker.activate()
    expect(await caches.match(path)).toBeUndefined()
    expect(await worker.get(path)).toBe(`of ${path}`)
    network.fetch = () => new Response("Down", { status: 502 })
    expect(await worker.get(path)).toBe(`of ${path}`)
  }
)

test.each(["rtex", "tex", "texyon"])(
  "updates only previously used %s scripts for offline use",
  async (name) => {
    const caches = fakeCaches()
    const network = { fetch: serve(ourPage) }
    const files = (version: number) =>
      ["rtex", "tex", "texyon"].map(
        (engine) => `/assets/${engine}-worker-${version}.js`
      )
    const old = run(workerOf(ourPage, files(1)), caches, network)
    await old.install()
    await old.activate()
    await old.get(`/assets/${name}-worker-1.js`)
    const next = run(workerOf(ourPage, files(2)), caches, network)
    await next.install()
    await next.activate()
    network.fetch = () => new Response("offline", { status: 502 })
    for (const path of files(2))
      expect(await next.get(path)).toBe(
        path.includes(`/${name}-`) ? `of ${path}` : "offline"
      )
  }
)

test("an engine that only said what it can build was not used", async () => {
  const caches = fakeCaches()
  const network = { fetch: serve(ourPage) }
  const files = (version: number) =>
    ["tex-driver", "tex-worker", "rtex-worker", "bibtex"].map(
      (name) => `/assets/${name}-${version}.js`
    )
  const old = run(workerOf(ourPage, files(1)), caches, network)
  await old.install()
  await old.activate()
  for (const path of files(1)) expect(await caches.match(path)).toBeUndefined()
  for (const name of ["tex-driver", "rtex-worker"])
    await old.get(`/assets/${name}-1.js`)
  const next = run(workerOf(ourPage, files(2)), caches, network)
  await next.install()
  await next.activate()
  const kept = await Promise.all(files(2).map((path) => caches.match(path)))
  expect(kept.map(Boolean)).toEqual([false, false, true, true])
})

test("a worker comes from the server each time, because its policy can change", async () => {
  const worker = "/assets/rtex-worker-1.js"
  const caches = fakeCaches()
  const network = { fetch: serve(ourPage) }
  const old = run(workerOf(ourPage, [script, worker]), caches, network)
  await old.install()
  await old.activate()
  expect(await old.get(worker)).toBe(`of ${worker}`)

  const changed: Fetch = (path) =>
    path === worker ? answer(path, "changed") : serve(ourPage)(path)
  network.fetch = changed
  expect(await old.get(worker)).toBe("changed")
  // The one from last time if the server has none.
  network.fetch = () => new Response("Down", { status: 502 })
  expect(await old.get(worker)).toBe("changed")

  // A new version does not take over the one of the version before.
  const newPage = ourPage.replace("</head>", "<!-- new --></head>")
  network.fetch = (path) =>
    path === worker ? answer(path, "newer") : serve(newPage)(path)
  const next = run(workerOf(newPage, [script, worker]), caches, network)
  await next.install()
  await next.activate()
  network.fetch = () => new Response("Down", { status: 502 })
  expect(await next.get(worker)).toBe("newer")
})
