import { cp, readdir, readFile, writeFile } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import type { AddressInfo } from "node:net"
import { join, resolve } from "node:path"
import { buffer } from "node:stream/consumers"

/**
 * Plays S3 for browsers: on another origin, with a CORS policy. The server's
 * own tests check signatures.
 */
export async function openBucket() {
  const files = new Map<string, Buffer>()
  const bucket = {
    url: "",
    files,
    /** The origin of the page that may read from it. */
    allowed: "",
    /** What came with a link, such as `GET /papers/…`. */
    linked: [] as string[],
    refusesLinks: false,
    close: () => http.close(),
  }
  const http = createServer(
    (request, response) => void answer(request, response)
  )
  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url!, bucket.url)
    if (request.headers.origin === bucket.allowed) {
      response.setHeader("access-control-allow-origin", bucket.allowed)
      response.setHeader("access-control-allow-methods", "GET, PUT")
    }
    const isLinked = searchParams.has("X-Amz-Signature")
    if (isLinked && bucket.refusesLinks) return response.writeHead(403).end()
    if (isLinked) bucket.linked.push(`${request.method} ${pathname}`)
    response.setHeader("etag", '"x"')
    const caching = searchParams.get("response-cache-control")
    if (caching) response.setHeader("cache-control", caching)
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

/** What a server needs to keep its files there, and to hand out links. */
export const settingsOf = ({ url }: { url: string }) => ({
  UNITEX_S3_ENDPOINT: url,
  UNITEX_S3_BUCKET: "papers",
  UNITEX_S3_ACCESS_KEY_ID: "key",
  UNITEX_S3_SECRET_ACCESS_KEY: "secret",
})

/** Where TeX Live's files of the tests are. */
const texliveFolders = [
  "../../packages/compiler-rtex/test/texlive",
  "../../packages/compiler-tex/test/texlive",
  // What a new article needs besides.
  "../app/article-fonts",
].map((folder) => resolve(import.meta.dirname, folder))

/** The same in one folder, as a server has them that serves them itself. */
export async function makeTexliveFolder(folder: string) {
  for (const part of texliveFolders) await cp(part, folder, { recursive: true })
  await writeFile(join(folder, "version"), texliveVersion)
  return { UNITEX_TEXLIVE_FOLDER: folder }
}

/** They are in another bucket at the same address. */
export async function addTexlive({ url, files }: Bucket) {
  for (const folder of texliveFolders) {
    for (const name of await readdir(folder)) {
      files.set(`/texlive/${name}`, await readFile(join(folder, name)))
    }
  }
  return {
    UNITEX_TEXLIVE_S3_ENDPOINT: url,
    UNITEX_TEXLIVE_S3_BUCKET: "texlive",
    UNITEX_TEXLIVE_S3_ACCESS_KEY_ID: "reader",
    UNITEX_TEXLIVE_S3_SECRET_ACCESS_KEY: "secret",
    UNITEX_TEXLIVE_VERSION: texliveVersion,
  }
}
type Bucket = Awaited<ReturnType<typeof openBucket>>
/** The manifest of these files. */
const texliveVersion =
  "4d623e84902caa0087d549a54b2584ac737f63ec1b3c4ebbc71ff3205e16a744"
