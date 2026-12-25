import {
  createProject,
  hashContent,
  type Bytes,
  type ContentHash,
  type ProjectId,
} from "@unitex/project-model"
import { MemoryBlobStore } from "@unitex/project-model/memory"
import { ApiError, type Client } from "@unitex/server-api"
import { expect, test, vi } from "vitest"

import { createServerFiles } from "../src/server/server-files.ts"

/** The part of a server that keeps files. */
function fileServer() {
  const files = new Map<string, Bytes>()
  const refused = new Map<string, ApiError>()
  let running = 0
  const server = {
    files,
    refused,
    mostAtOnce: 0,
    downloads: 0,
    client: {
      findMissingFiles: async ({ body }) => ({
        missing: body.hashes.filter(
          (hash) => !files.has(hash)
        ) as ContentHash[],
      }),
      async uploadFile({ params, body }) {
        server.mostAtOnce = Math.max(server.mostAtOnce, ++running)
        await new Promise((resolve) => setTimeout(resolve, 20))
        running--
        const error = refused.get(params.hash)
        if (error) throw error
        files.set(params.hash, body)
      },
      async downloadFile({ params }) {
        server.downloads++
        await new Promise((resolve) => setTimeout(resolve, 20))
        const bytes = files.get(params.hash)
        if (!bytes) throw new ApiError(404, "not-found", "Not there")
        return bytes
      },
    } as Pick<
      Client,
      "findMissingFiles" | "uploadFile" | "downloadFile"
    > as Client,
  }
  return server
}

async function projectWith(contents: Bytes[]) {
  const files = await Promise.all(
    contents.map(async (bytes, i) => ({
      path: `${i}.png`,
      blob: { hash: await hashContent(bytes), size: bytes.length },
    }))
  )
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [{ path: "main.typ", text: "" }, ...files],
  })
  if (!created.ok) throw new Error("Not created")
  return {
    project: created.project,
    hashes: files.map(({ blob }) => blob.hash),
  }
}

const pictures = [1, 2, 3, 4, 5].map((n) => new Uint8Array([n]))

function openAt(
  { client }: ReturnType<typeof fileServer>,
  onServer: ContentHash[] = [],
  isAdmitted = async () => true
) {
  const local = new MemoryBlobStore()
  const files = createServerFiles({
    client,
    scope: crypto.randomUUID(),
    project: crypto.randomUUID() as ProjectId,
    local,
    onServer,
    isAdmitted,
    onAnswer: () => {},
  })
  return { local, files }
}

test("sends what was added offline, two at a time, and others get it", async () => {
  const server = fileServer()
  const { project, hashes } = await projectWith(pictures)
  const ann = openAt(server)
  for (const picture of pictures) await ann.files.blobs.put(picture)
  ann.files.follow(project)
  await vi.waitFor(() =>
    expect(ann.files.getState().unsent).toHaveLength(pictures.length)
  )

  // Ben is there before the files are.
  const ben = openAt(server)
  ben.files.follow(project)
  ben.files.setConnected(true)
  await vi.waitFor(async () =>
    expect(await ben.files.blobs.get(hashes[0]!)).toBeNull()
  )
  ann.files.setMayWrite(true)
  ann.files.setConnected(true)
  await vi.waitFor(() => expect(ann.files.getState().unsent).toEqual([]))
  expect(server.mostAtOnce).toBe(2)
  await vi.waitFor(
    () => expect(ben.files.getState().arrived).toBe(pictures.length),
    { timeout: 5000 }
  )
  expect(await ben.local.get(hashes[4]!)).toEqual(pictures[4])
  ann.files.stop()
  ben.files.stop()
})

test("says why a file was refused, and tries again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const server = fileServer()
  const { project, hashes } = await projectWith(pictures.slice(0, 2))
  const [bad, good] = hashes as [ContentHash, ContentHash]
  const error = new ApiError(413, "too-large", "No")
  server.refused.set(bad, error)
  const { files } = openAt(server)
  for (const picture of pictures) await files.blobs.put(picture)
  files.follow(project)
  files.setMayWrite(true)
  files.setConnected(true)
  await vi.waitFor(() => {
    expect(files.getState().uploadProblems).toEqual([
      { hash: bad, error, isFinal: true },
    ])
    expect(server.files.has(good)).toBe(true)
  })
  expect(files.getState().unsent).toEqual([bad])

  server.refused.clear()
  files.retry()
  await vi.waitFor(() =>
    expect(files.getState()).toMatchObject({ unsent: [], uploadProblems: [] })
  )
  files.stop()
})

test("takes nothing from the server that is not what it should be", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const server = fileServer()
  const { project, hashes } = await projectWith(pictures.slice(0, 1))
  const hash = hashes[0]!
  server.files.set(hash, new Uint8Array([9, 9]))
  const { files, local } = openAt(server)
  files.follow(project)
  files.setConnected(true)
  await vi.waitFor(async () => {
    expect(server.downloads).toBeGreaterThan(0)
    expect(await files.blobs.get(hash)).toBeNull()
  })
  expect(await local.has(await hashContent(new Uint8Array([9, 9])))).toBe(false)
  files.stop()
})

test("still knows what was sent when the server gives no answer", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const server = fileServer()
  const { project, hashes } = await projectWith(pictures.slice(0, 1))
  const find = vi
    .spyOn(server.client, "findMissingFiles")
    .mockRejectedValue(new Error("Down"))
  const { files, local } = openAt(server, hashes)
  await local.put(pictures[0]!)
  files.follow(project)
  files.setConnected(true)
  await vi.waitFor(() => expect(find).toHaveBeenCalled())
  expect(await files.hasUnsent()).toBe(false)
  files.stop()
})

test("sends no file while someone else is signed in", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const server = fileServer()
  const { project, hashes } = await projectWith(pictures.slice(0, 1))
  let isAnn = false
  const asked = vi.fn(async () => isAnn)
  const { files, local } = openAt(server, [], asked)
  await local.put(pictures[0]!)
  files.follow(project)
  files.setMayWrite(true)
  files.setConnected(true)
  await vi.waitFor(() => expect(asked).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect([...server.files.keys()]).toEqual([])
  isAnn = true
  files.retry()
  await vi.waitFor(() => expect([...server.files.keys()]).toEqual(hashes))
  files.stop()
})
