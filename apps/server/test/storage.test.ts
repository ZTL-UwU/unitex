import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hashContent, type ProjectId } from "@unitex/project-model"
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

import { readConfig } from "../src/config.ts"
import { cleanUp, openFileStores } from "../src/storage.ts"
import { projectFile } from "../src/schema.ts"
import { startFakeS3Server } from "./fake-s3.ts"
import { startServer, type Person, type TestServer } from "./server.ts"

let server: TestServer
let ann: Person
let folder: string
beforeAll(async () => {
  server = await startServer()
  ann = await server.person("ann")
  folder = await mkdtemp(join(tmpdir(), "unitex-storage-"))
})
afterAll(async () => {
  await server.close()
  await rm(folder, { recursive: true })
})

const required = {
  UNITEX_URL: "https://unitex.test",
  UNITEX_SECRET: "0123456789abcdef0123456789abcdef",
  DATABASE_URL: "postgres://localhost/unitex",
}
const open = (settings: Record<string, string>) =>
  openFileStores(readConfig({ ...required, ...settings }))
const later = () => Date.now() + 60_000

const newProject = async () =>
  (await ann.client.createProject({ body: { name: "Paper" } })).id
async function upload(project: ProjectId, text: string) {
  const body = new TextEncoder().encode(text)
  const hash = await hashContent(body)
  await ann.client.uploadFile({ params: { project, hash }, body })
  return hash
}

test("files go where the settings say, and a mistake names its setting", async () => {
  const project = crypto.randomUUID() as ProjectId
  const disk = await open({ UNITEX_DATA_FOLDER: join(folder, "data") })
  const hash = await disk.of(project).put(new Uint8Array([1]))
  const again = await open({ UNITEX_DATA_FOLDER: join(folder, "data") })
  expect(await again.of(project).has(hash)).toBe(true)

  const file = join(folder, "file")
  await writeFile(file, "")
  await expect(open({ UNITEX_DATA_FOLDER: file })).rejects.toThrow(
    /UNITEX_DATA_FOLDER: /
  )

  const s3 = await startFakeS3Server(["papers"])
  s3.corsOrigin = "http://127.0.0.1:3000"
  try {
    const settings = {
      // Browsers only refuse an http:// bucket if the app has https://.
      UNITEX_URL: s3.corsOrigin,
      UNITEX_DATA_FOLDER: file,
      UNITEX_S3_ENDPOINT: s3.url,
      UNITEX_S3_BUCKET: "papers",
      UNITEX_S3_PREFIX: "unitex",
      UNITEX_S3_ACCESS_KEY_ID: s3.accessKeyId,
      UNITEX_S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
    }
    await (await open(settings)).of(project).put(new Uint8Array([1]))
    expect([...s3.buckets.get("papers")!.keys()]).toEqual([
      `unitex/${project}/${hash}`,
    ])

    for (const [name, value] of [
      ["UNITEX_S3_BUCKET", "missing"],
      ["UNITEX_S3_SECRET_ACCESS_KEY", "a-wrong-s3cret"],
      ["UNITEX_S3_ENDPOINT", "http://127.0.0.1:1"],
    ] as const) {
      const error = await open({ ...settings, [name]: value }).catch(String)
      expect(error, name).toMatch(/UNITEX_S3_ENDPOINT and UNITEX_S3_BUCKET: S3/)
      expect(error).not.toContain(s3.secretAccessKey)
      expect(error).not.toContain("a-wrong-s3cret")
    }
  } finally {
    await s3.close()
  }
})

test("the clean-up deletes the files of a deleted project, and no others", async () => {
  const [mine, other] = [await newProject(), await newProject()]
  const hash = await upload(mine, "in two projects")
  await upload(other, "in two projects")
  const isThere = (project: ProjectId) => server.filesOf(project).has(hash)

  await ann.client.deleteProject({ params: { project: mine } })
  // Too young: it could belong to an upload that is not finished.
  await cleanUp(server.db, server.stores)
  expect(await isThere(mine)).toBe(true)

  await cleanUp(server.db, server.stores, later())
  expect(await isThere(mine)).toBe(false)
  expect(await isThere(other)).toBe(true)
})

test("a file that the clean-up deletes during its upload is stored again", async () => {
  const project = await newProject()
  const { stores, db } = server
  const blobs = server.filesOf(project)
  const put = blobs.put.bind(blobs)
  const putting = vi.spyOn(blobs, "put").mockImplementationOnce(async (b) => {
    const stored = await put(b)
    await cleanUp(db, stores, later())
    expect(await blobs.has(stored)).toBe(false)
    return stored
  })
  const hash = await upload(project, "stored twice")
  expect(await blobs.has(hash)).toBe(true)
  putting.mockRestore()
})

// PGlite has one connection, whose locks never exclude each other.
describe.runIf(process.env["UNITEX_TEST_DATABASE_URL"])("with locks", () => {
  test("an upload and the clean-up never meet at one file", async () => {
    const { stores, db } = server
    const project = await newProject()
    const blobs = server.filesOf(project)
    // The clean-up comes when the upload has seen the file, but has no row.
    const has = blobs.has.bind(blobs)
    const looking = vi.spyOn(blobs, "has").mockImplementationOnce(async (h) => {
      const isThere = await has(h)
      await cleanUp(db, stores, later())
      return isThere
    })
    const hash = await upload(project, "raced for")
    looking.mockRestore()
    expect(await blobs.has(hash)).toBe(true)

    // The upload comes while the clean-up deletes, and has to wait for it.
    await db.delete(projectFile).where(eq(projectFile.projectId, project))
    let uploading: Promise<unknown> | undefined
    const remove = blobs.delete.bind(blobs)
    const deleting = vi
      .spyOn(blobs, "delete")
      .mockImplementationOnce(async (hash) => {
        uploading = upload(project, "raced for")
        await new Promise((resolve) => setTimeout(resolve, 200))
        await remove(hash)
      })
    await cleanUp(db, stores, later())
    await uploading
    deleting.mockRestore()
    expect(await blobs.has(hash)).toBe(true)
  })

  test("two uploads of one file don't wait for each other", async () => {
    const projects = [await newProject(), await newProject()]
    let both = () => {}
    const met = new Promise<void>((resolve) => (both = resolve))
    let count = 0
    for (const project of projects) {
      vi.spyOn(server.filesOf(project), "has").mockImplementation(async () => {
        if (++count === 2) both()
        await met
        return true
      })
    }
    await Promise.all(projects.map((project) => upload(project, "two")))
  })

  test("an upload fails if its connection is lost, and the server goes on", async () => {
    const project = await newProject()
    const { stores, db } = server
    const blobs = server.filesOf(project)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const looking = vi.spyOn(blobs, "has").mockImplementationOnce(async () => {
      await db.execute(sql`
        select pg_terminate_backend(pid) from pg_locks
        where locktype = 'advisory' and database =
          (select oid from pg_database where datname = current_database())`)
      await vi.waitFor(() => expect(log).toHaveBeenCalled())
      await cleanUp(db, stores, later())
      return true
    })
    await expect(upload(project, "unlocked")).rejects.toMatchObject({
      code: "internal",
    })
    looking.mockRestore()
    // Only text: the error itself contains the connection.
    expect(log.mock.calls[0]).toEqual([
      expect.stringMatching(/^Lost a database connection: .+ \(57P01\)$/),
    ])
    log.mockRestore()

    const hash = await hashContent(new TextEncoder().encode("unlocked"))
    const { missing } = await ann.client.findMissingFiles({
      params: { project },
      body: { hashes: [hash] },
    })
    expect(missing).toEqual([hash])
  })
})

test("a storage that fails is said clearly, and leaves no row", async () => {
  const project = await newProject()
  const blobs = server.filesOf(project)
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const full = vi
    .spyOn(blobs, "put")
    .mockRejectedValueOnce(new Error("ENOSPC: no space left on device"))
  await expect(upload(project, "too much")).rejects.toMatchObject({
    code: "storage-unavailable",
  })
  const hash = await hashContent(new TextEncoder().encode("too much"))
  const { missing } = await ann.client.findMissingFiles({
    params: { project },
    body: { hashes: [hash] },
  })
  expect(missing).toEqual([hash])

  // And the next one works.
  await upload(project, "too much")
  const gone = vi.spyOn(blobs, "read").mockRejectedValueOnce(new Error("down"))
  await expect(
    ann.client.downloadFile({ params: { project, hash } })
  ).rejects.toMatchObject({ code: "storage-unavailable" })
  expect(log).toHaveBeenCalledTimes(2)
  for (const spy of [full, gone, log]) spy.mockRestore()
})
