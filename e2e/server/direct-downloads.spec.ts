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

for (const isAllowed of [true, false]) {
  test(`a file comes ${isAllowed ? "from the bucket" : "through the server if the bucket refuses the page"}`, async ({
    ann,
    ben,
    bucket,
  }) => {
    const id = await ann.create("Poster")
    await ann.invite(id, ben, "editor")
    const { page } = ann
    await choose(
      page,
      () => page.getByRole("button", { name: "Add files" }).first().click(),
      picture
    )
    await expect(page.getByRole("img", { name: "Image dot.png" })).toBeVisible()
    await expect.poll(() => bucket.files.size).toBe(1)

    if (!isAllowed) bucket.allowed = ""
    const ways: string[] = []
    ben.page.on("requestfinished", (request) => {
      const { origin, pathname, search } = new URL(request.url())
      if (origin === bucket.url) ways.push("bucket")
      else if (/\/files\/\w{64}$/.test(pathname) && !search) ways.push("server")
    })
    await ben.open(id)
    await file(ben.page, "dot.png").click()
    await expect(
      ben.page.getByRole("img", { name: "Image dot.png" })
    ).toBeVisible()
    expect(ways).toEqual([isAllowed ? "bucket" : "server"])
  })
}
