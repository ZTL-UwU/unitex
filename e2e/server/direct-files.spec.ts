import { choose, file } from "../app/app.ts"
import { openBucket, settingsOf } from "./bucket.ts"
import { startUnitexServer } from "./server.ts"
import { expect, test as base } from "./sync.ts"

const picture = {
  name: "dot.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==",
    "base64"
  ),
}

const test = base.extend<{ bucket: Awaited<ReturnType<typeof openBucket>> }>({
  bucket: async ({}, use) => {
    const bucket = await openBucket()
    await use(bucket)
    bucket.close()
  },
  server: async ({ gate, bucket }, use) => {
    const url = `http://127.0.0.1:${gate.port}`
    bucket.allowed = url
    const server = await startUnitexServer(gate.port + 20, {
      UNITEX_URL: url,
      ...settingsOf(bucket),
    })
    await use({ ...server, url })
    await server.stop()
  },
})

test("files go between people and the bucket, and the server sees none", async ({
  ann,
  ben,
  bucket,
}) => {
  const id = await ann.create("Poster")
  await ann.invite(id, ben, "editor")
  const sent: string[] = []
  for (const { page } of [ann, ben]) {
    page.on("request", (request) => {
      const { origin, pathname } = new URL(request.url())
      if (origin !== bucket.url && request.method() === "PUT") {
        sent.push(pathname)
      }
    })
  }
  bucket.linked.length = 0
  const { page } = ann
  await choose(
    page,
    () => page.getByRole("button", { name: "Add files" }).first().click(),
    picture
  )
  await expect(page.getByRole("img", { name: "Image dot.png" })).toBeVisible()
  await expect.poll(() => bucket.files.size).toBe(1)
  const [path] = bucket.files.keys()
  expect(path).toContain(`/${id}/`)
  expect(bucket.files.get(path!)).toEqual(picture.buffer)

  // If the bucket is away for a moment, the file comes later.
  bucket.refusesLinks = true
  await ben.open(id)
  await file(ben.page, "dot.png").click()
  await expect(ben.page.getByRole("tree")).toBeVisible()
  expect(bucket.linked.filter((name) => name.startsWith("GET"))).toEqual([])
  bucket.refusesLinks = false
  await expect(
    ben.page.getByRole("img", { name: "Image dot.png" })
  ).toBeVisible({ timeout: 15_000 })
  expect(bucket.linked).toContain(`PUT ${path}`)
  expect(bucket.linked).toContain(`GET ${path}`)
  expect(sent).toEqual([])
})
