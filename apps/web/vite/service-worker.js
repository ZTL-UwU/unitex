/**
 * Lets the app itself open without a connection. `offline.ts` fills in what is
 * in capitals. It never touches `/api/`: projects are kept by the page.
 *
 * Each version of the app has a cache of its own. A new version waits until no
 * window runs the old one, as browsers do unless one tells them not to. Until
 * then the old files stay, because a server only has the new ones.
 */
const NAME = "unitex-app __VERSION__"
/** What the app needs to open, in kilobytes and not in tens of megabytes. */
const FIRST = ["__FIRST__"]
/** Everything in `/assets/`. Names have a hash of the content. */
const ALL = ["__ALL__"]

const ENGINES = "__ENGINES__"
const ENGINE_LIST = "/.unitex-engine-files"

const PAGE = "/index.html"
/** In our page, and not in that of a network that wants a sign-in first. */
const MARK = 'name="application-name" content="unitex"'
/** What the server's settings change, although the name stays: their policy. */
const WORKER = /^\/assets\/(?:[\w-]+-)?worker-[\w-]+\.js$/
/** A connection that says nothing for this long counts as none. */
const PATIENCE_MS = 4000
const FILES_AT_ONCE = 6

self.addEventListener("install", (event) => event.waitUntil(install()))

self.addEventListener("activate", (event) => {
  event.waitUntil(cleanUp().then(() => self.clients.claim()))
})

self.addEventListener("fetch", (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  if (request.method !== "GET" || origin !== self.location.origin) return
  if (pathname.startsWith("/assets/")) {
    event.respondWith(asset(event))
  } else if (
    request.mode === "navigate" &&
    !pathname.startsWith("/api/") &&
    !pathname.includes(".")
  ) {
    event.respondWith(page(request))
  }
})

async function install() {
  try {
    await fill(await caches.open(NAME))
  } catch (error) {
    // This version may never come again. The browser's own cache has the files.
    await caches.delete(NAME)
    throw error
  }
}

async function fill(cache) {
  // Hashed names can all change together, so remember the previous groups. An
  // engine was used if its worker is there. The driver alone says nothing,
  // because the app asks each one whether it can build a project.
  const waiting = [...FIRST]
  const used = new Set()
  for (const name of await caches.keys()) {
    if (name === NAME || !name.startsWith("unitex-app ")) continue
    const old = await caches.open(name)
    const paths = new Set(
      (await old.keys()).map((request) => new URL(request.url).pathname)
    )
    const list = await old.match(ENGINE_LIST)
    const groups = list ? await list.json() : {}
    for (const engine of Object.keys(ENGINES)) {
      // Older builds have no list, but their workers have stable prefixes.
      if (
        list
          ? groups[engine]?.some((path) => WORKER.test(path) && paths.has(path))
          : [...paths].some((path) =>
              path.startsWith("/assets/" + engine + "-worker-")
            )
      )
        used.add(engine)
    }
  }
  for (const engine of used)
    waiting.push(...ENGINES[engine].filter((path) => path.endsWith(".js")))
  await cache.put(ENGINE_LIST, new Response(JSON.stringify(ENGINES)))
  const loadSome = async () => {
    try {
      while (waiting.length > 0) await load(waiting.shift())
    } finally {
      // If one fails, the others need not go on.
      waiting.length = 0
    }
  }
  async function load(path) {
    if (await cache.match(path)) return
    // The version before mostly has the same files.
    const response = WORKER.test(path)
      ? await fetch(path, { cache: "no-cache" })
      : ((await caches.match(path)) ?? (await fetch(path)))
    if (!isAsset(response, path)) throw new Error(`${path} is something else`)
    await cache.put(path, response)
  }
  const loading = Array.from({ length: FILES_AT_ONCE }, loadSome)
  // All of them, so that none puts something into a cache that is gone.
  const results = await Promise.allSettled(loading)
  const failed = results.find(({ status }) => status === "rejected")
  if (failed) throw failed.reason
  // Last, because it needs all of the others.
  const response = await fetch(PAGE, { cache: "no-cache" })
  const isOurs = (await response.clone().text()).includes(MARK)
  if (!isPlain(response) || !isOurs) throw new Error("The page is another")
  await cache.put(PAGE, response)
}

/** Nothing runs the versions before any more. */
async function cleanUp() {
  const cache = await caches.open(NAME)
  const wanted = new Set(ALL)
  for (const name of await caches.keys()) {
    if (name === NAME || !name.startsWith("unitex-app")) continue
    try {
      const old = await caches.open(name)
      for (const request of await old.keys()) {
        // Such as an engine that was used, and is still the same.
        if (!wanted.has(new URL(request.url).pathname)) continue
        if (await cache.match(request)) continue
        await cache.put(request, await old.match(request))
      }
    } catch {
      // There is no space for both. Then they are loaded once more.
    }
    await caches.delete(name)
  }
}

const isPlain = (response) => response.status === 200 && !response.redirected

/** Pages can come instead of files, from a proxy or a network's sign-in. */
function isAsset(response, path) {
  const type = response.headers.get("content-type") ?? ""
  if (!isPlain(response) || type.includes("html")) return false
  if (path.endsWith(".js")) return type.includes("javascript")
  if (path.endsWith(".css")) return type.includes("css")
  if (path.endsWith(".wasm")) return type.includes("wasm")
  return true
}

async function asset(event) {
  const { request } = event
  const { pathname } = new URL(request.url)
  const isWorker = WORKER.test(pathname)
  // Also in those of other versions: a window can be older or newer than this.
  const known = await caches.match(request)
  if (known && !isWorker) return known
  const response = isWorker
    ? await newest(fetch(request, { cache: "no-cache" }), known)
    : await fetch(request)
  if (response === known) return known
  if (isAsset(response, pathname)) {
    const copy = response.clone()
    // There may be no space for it. Then it needs a connection.
    event.waitUntil(
      caches
        .open(NAME)
        .then((cache) => cache.put(request, copy))
        .catch(() => {})
    )
  }
  return response
}

/** What the server answers in time, or else `known` if there is one. */
async function newest(loading, known) {
  if (!known) return loading
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, null))
  const response = await Promise.race([loading.catch(() => null), late])
  return response?.status === 200 ? response : known
}

/** The newest page if the server answers, or else the one from last time. */
async function page(request) {
  const fresh = fetch(request).catch(() => null)
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, null))
  const response = await Promise.race([fresh, late])
  // A proxy answers with these while its server is down.
  if (response && response.status < 500) return response
  const cache = await caches.open(NAME)
  return (
    (await cache.match(PAGE)) ?? response ?? (await fresh) ?? Response.error()
  )
}
