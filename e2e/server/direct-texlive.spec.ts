import {
  createProject,
  drawing,
  isBuilt,
  sheet,
  useEngines,
} from "../app/app.ts"
import { addTexlive, openBucket, settingsOf } from "./bucket.ts"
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
  page,
}) => {
  test.slow()
  await useEngines(page, "real")
  const passedOn: string[] = []
  page.context().on("response", (response) => {
    const { pathname } = new URL(response.url())
    const isOurs = pathname.startsWith("/api/v1/texlive/")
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
})
