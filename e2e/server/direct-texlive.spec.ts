import {
  createProject,
  drawing,
  isBuilt,
  sheet,
  useEngines,
} from "../app/app.ts"
import {
  addTexlive,
  makeTexliveFolder,
  openBucket,
  settingsOf,
} from "./bucket.ts"
import { expect, startUnitexServer, test as base } from "./server.ts"

let bucket: Awaited<ReturnType<typeof openBucket>>
const test = base.extend({
  server: [
    async ({}, use, { parallelIndex }) => {
      bucket = await openBucket()
      const port = 4210 + parallelIndex
      bucket.allowed = `http://127.0.0.1:${port}`
      const server = await startUnitexServer(port, {
        ...settingsOf(bucket),
        ...(await addTexlive(bucket)),
      })
      await use(server)
      await server.stop()
      bucket.close()
    },
    { scope: "worker" },
  ],
})

test("the LaTeX engine gets TeX Live from the bucket, and keeps it", async ({
  browser,
  baseURL,
}) => {
  test.slow()
  // `page` stops requests to other addresses, and without the browser's cache.
  const page = await browser.newPage({ baseURL })
  await useEngines(page, "real")
  const passedOn: string[] = []
  page.context().on("response", (response) => {
    const { pathname } = new URL(response.url())
    // What comes from the browser's cache may have our address, but it has the
    // bucket's headers.
    const isOurs =
      pathname.startsWith("/api/v1/texlive/") &&
      !response.headers()["access-control-allow-origin"]
    if (isOurs && response.status() !== 302) passedOn.push(pathname)
  })
  await createProject(page, "Article", "LaTeX")
  await expect(drawing(page)).toBeVisible({ timeout: 60_000 })
  await isBuilt(page, { timeout: 60_000 })
  await expect(sheet(page, 1)).toContainText("Donald E. Knuth")
  expect(passedOn).toEqual([])
  const files = bucket.linked.filter((name) => name.includes("/texlive/"))
  expect(files.length).toBeGreaterThan(10)
  // Once each for the browser, and the first once more for the server's check.
  expect(files.length).toBe(new Set(files).size + 1)
  await page.close()
})

test("a browser that was here before gets them from the new place", async ({
  browser,
}, testInfo) => {
  test.slow()
  const port = 4260 + testInfo.parallelIndex
  const url = `http://127.0.0.1:${port}`
  const other = await openBucket()
  other.allowed = url
  const page = await browser.newPage({ baseURL: url, serviceWorkers: "allow" })
  let server = await startUnitexServer(
    port,
    await makeTexliveFolder(testInfo.outputPath("texlive"))
  )
  try {
    await useEngines(page, "real")
    await createProject(page, "Article", "LaTeX")
    await isBuilt(page, { timeout: 60_000 })
    // From now on, the service worker keeps the engine's script.
    await page.evaluate(async () => void (await navigator.serviceWorker.ready))
    await page.reload()
    await isBuilt(page, { timeout: 60_000 })
    const isKept = () =>
      page.evaluate(async () => {
        const names = await caches.keys()
        const all = await Promise.all(
          names.map(async (name) => (await caches.open(name)).keys())
        )
        return all.flat().some(({ url }) => url.includes("/rtex-worker-"))
      })
    await expect.poll(isKept).toBe(true)

    await server.stop()
    server = await startUnitexServer(port, {
      ...settingsOf(other),
      ...(await addTexlive(other)),
    })
    // The files of TeX Live are gone. What the service worker has stays.
    const devtools = await page.context().newCDPSession(page)
    await devtools.send("Network.clearBrowserCache")
    other.linked.length = 0
    await page.reload()
    await expect(drawing(page)).toBeVisible({ timeout: 60_000 })
    await isBuilt(page, { timeout: 60_000 })
    expect(other.linked.length).toBeGreaterThan(10)
  } finally {
    await page.close()
    await server.stop()
    other.close()
  }
})
