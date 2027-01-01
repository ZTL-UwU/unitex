import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, test, vi } from "vitest"

import { checkTexlive } from "../src/storage.ts"
import { startFakeS3Server } from "./fake-s3.ts"
import { startServer } from "./server.ts"

const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

async function fixture() {
  const files = new Map<string, Buffer>()
  function add(data: Buffer) {
    const id = hash(data)
    files.set(id, data)
    return id
  }
  const ids = ["a", "b", "c"].map((letter) => add(Buffer.alloc(1024, letter)))
  const version = add(Buffer.from("{}"))
  const requests: string[] = []
  let corsOrigin = ""
  /** What it says first instead. */
  const answers: ((response: ServerResponse) => void)[] = []
  const upstream = createServer((request, response) => {
    requests.push(request.url!)
    if (corsOrigin) {
      response.setHeader("access-control-allow-origin", corsOrigin)
    }
    const content = files.get(request.url!.slice("/bundle/".length))
    if (answers.length) return answers.shift()!(response)
    response.writeHead(content ? 200 : 404).end(content)
  })
  upstream.listen(0, "127.0.0.1")
  await once(upstream, "listening")
  const { port } = upstream.address() as AddressInfo
  const source = { version, from: `http://127.0.0.1:${port}/bundle` }
  return {
    source,
    requests,
    ids,
    files,
    answers,
    allow: (origin: string) => void (corsOrigin = origin),
    async close() {
      upstream.close()
      upstream.closeAllConnections()
    },
  }
}

test("the server does not start without what it is told to use", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { version } = data.source
  const folder = await mkdtemp(join(tmpdir(), "texlive-"))
  onTestFinished(() => rm(folder, { recursive: true }))
  await expect(
    checkTexlive({ origin: "", texliveFolder: folder })
  ).rejects.toThrow("UNITEX_TEXLIVE_FOLDER")
  await writeFile(join(folder, "version"), version + "\n")
  await writeFile(join(folder, version), "{}")
  await checkTexlive({ origin: "", texliveFolder: folder })
  for (const text of ["", ".", "../"]) {
    await writeFile(join(folder, "version"), text + "\n")
    await expect(
      checkTexlive({ origin: "", texliveFolder: folder })
    ).rejects.toThrow("UNITEX_TEXLIVE_FOLDER")
  }
  const from = {
    endpoint: "http://127.0.0.1:9000",
    bucket: "tex",
    region: "auto",
    accessKeyId: "reader",
    secretAccessKey: "hidden-key",
    forcePathStyle: false,
  }
  await expect(
    checkTexlive({ origin: "", texliveSource: { ...data.source, from } })
  ).rejects.toThrow("UNITEX_TEXLIVE_S3_ENDPOINT")
})

test("browsers get the files from a bucket themselves, and keep them", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const s3 = await startFakeS3Server(["tex"])
  onTestFinished(() => s3.close())
  for (const [id, bytes] of data.files) {
    const object = { bytes: new Uint8Array(bytes), lastModified: new Date() }
    s3.buckets.get("tex")!.set(`2026/${id}`, object)
  }
  const from = {
    endpoint: s3.url,
    bucket: "tex",
    prefix: "2026",
    region: s3.region,
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  }
  const texliveSource = { ...data.source, from }
  const server = await startServer({ texliveSource })
  onTestFinished(() => server.close())
  const { origin } = server.config
  await expect(checkTexlive({ origin, texliveSource })).rejects.toThrow(
    `CORS policy has to allow GET from ${origin}`
  )
  s3.corsOrigin = origin
  await checkTexlive({ origin, texliveSource })

  const day = 24 * 60 * 60_000
  // Right after the links have changed.
  const start = Math.ceil(Date.now() / (3 * day)) * 3 * day
  onTestFinished(() => void vi.useRealTimers())
  vi.useFakeTimers({ now: start, toFake: ["Date"] })
  const path = `/api/v1/texlive/${data.ids[0]}`
  const ask = async () => {
    const answer = await server.browser().fetch(path)
    expect(answer.status).toBe(302)
    const [, seconds] = /^public, max-age=(\d+)$/.exec(
      answer.headers.get("cache-control")!
    )!
    return { link: answer.headers.get("location")!, seconds: Number(seconds) }
  }
  const first = await ask()
  expect(first.seconds * 1000).toBe(3 * day)
  expect(first.link).not.toContain(s3.secretAccessKey)
  // The same one until then, so that browsers find it in their cache.
  vi.setSystemTime(start + 3 * day - 1000)
  expect(await ask()).toEqual({ link: first.link, seconds: 1 })
  // After a failure, one that no cache has.
  const again = await server.browser().fetch(`${path}?again=1`)
  expect(again.headers.get("location")).not.toBe(first.link)
  // Whoever kept the answer until the end still has days to follow it.
  vi.setSystemTime(start + 6 * day)
  const file = await fetch(first.link)
  expect(Buffer.from(await file.arrayBuffer())).toEqual(
    data.files.get(data.ids[0]!)
  )
  expect((await ask()).link).not.toBe(first.link)
  vi.setSystemTime(start + 7 * day + 1000)
  expect((await fetch(first.link)).status).toBe(403)

  const policy = async (path: string) =>
    (await server.browser().fetch(path)).headers.get("content-security-policy")
  for (const name of ["rtex", "tex"]) {
    expect(await policy(`/assets/${name}-worker-Ab1.js`)).toContain(
      ` ${s3.url}/tex/2026/;`
    )
  }
  // The page loads files ahead.
  expect(await policy("/")).toContain(`${s3.url}/tex/2026/;`)
  expect(await policy("/assets/typst-worker-Ab1.js")).not.toContain(s3.url)
})

test("browsers get the files from an address on the web themselves", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const texliveSource = data.source
  const server = await startServer({ texliveSource })
  onTestFinished(() => server.close())
  const { origin } = server.config
  await expect(checkTexlive({ origin, texliveSource })).rejects.toThrow(
    `CORS policy has to allow GET from ${origin}`
  )
  data.allow(origin)
  await checkTexlive({ origin, texliveSource })
  data.requests.length = 0
  const answer = await server.browser().fetch(`/api/v1/texlive/${data.ids[0]}`)
  expect(answer.headers.get("location")).toBe(
    `${data.source.from}/${data.ids[0]}`
  )
  expect(data.requests).toEqual([])
})

test("the start tells a wrong source from one that is down", async ({
  onTestFinished,
}) => {
  const data = await fixture()
  onTestFinished(data.close)
  const { answers, source, requests } = data
  data.allow("https://unitex.test")
  const check = (version = source.version) =>
    checkTexlive({
      origin: "https://unitex.test",
      texliveSource: { ...source, version },
    })
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  onTestFinished(() => warn.mockRestore())

  const down = (response: ServerResponse) => response.writeHead(503).end()
  answers.push(down, (response) => response.destroy())
  await check()
  expect(warn).not.toHaveBeenCalled()
  answers.push(down, down, down)
  await check()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("status 503"))

  // Browsers may not follow it, although we could.
  requests.length = 0
  const location = `${source.from}/${source.version}`
  answers.push((response) => response.writeHead(302, { location }).end())
  await expect(check()).rejects.toThrow("status 302")
  expect(requests).toHaveLength(1)
  answers.push((response) => response.end("<h1>Welcome</h1>"))
  await expect(check()).rejects.toThrow("UNITEX_TEXLIVE_VERSION")
  await expect(check("f".repeat(64))).rejects.toThrow("status 404")
})
