import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import { buffer } from "node:stream/consumers"

import { choose, file } from "../app/app.ts"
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

/**
 * Plays S3 for browsers: on another origin, with a CORS policy. The server's
 * own tests check signatures.
 */
async function openBucket() {
  const files = new Map<string, Buffer>()
  const bucket = { url: "", files, allowed: "", close: () => http.close() }
  const http = createServer(
    (request, response) => void answer(request, response)
  )
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url!, bucket.url)
    if (request.headers.origin === bucket.allowed) {
      response.setHeader("access-control-allow-origin", bucket.allowed)
    }
    response.setHeader("etag", '"x"')
    if (searchParams.has("list-type")) {
      return response.end(
        "<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>"
      )
    }
    if (request.method === "PUT") files.set(pathname, await buffer(request))
    if (request.method === "DELETE") files.delete(pathname)
    const content = files.get(pathname)
    if (request.method === "GET" || request.method === "HEAD") {
      if (!content) return response.writeHead(404).end()
      response.setHeader("content-length", content.length)
      return response.end(request.method === "GET" ? content : undefined)
    }
    return response.end()
  }
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
  bucket.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  return bucket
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
      UNITEX_S3_ENDPOINT: bucket.url,
      UNITEX_S3_BUCKET: "papers",
      UNITEX_S3_ACCESS_KEY_ID: "key",
      UNITEX_S3_SECRET_ACCESS_KEY: "secret",
      UNITEX_S3_DIRECT_DOWNLOADS: "on",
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
