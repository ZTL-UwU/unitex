import { createProject, openStoredProject } from "@unitex/project-model"
import type { Bytes, ContentHash, ProjectId } from "@unitex/project-model"
import { ApiError, type Client, type Project } from "@unitex/server-api"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openIndexedDbStorage } from "../src/indexeddb.ts"
import { openCopies } from "../src/server/copies.ts"
import { copyToServer } from "../src/server/new-project.ts"
import type { ServerHome } from "../src/server/server-document.ts"

/** Writes down what happens. `fail` can refuse any of it. */
function serverWith(fail: (what: string, count: number) => void = () => {}) {
  const calls: string[] = []
  let document: Bytes | null = null
  const call = (what: string) => {
    calls.push(what)
    fail(what, calls.filter((call) => call === what).length)
  }
  const id = crypto.randomUUID() as ProjectId
  const client = {
    async createProject({ body }): Promise<Project> {
      call("create")
      return { id, name: body.name, role: "owner", createdAt: 1, updatedAt: 1 }
    },
    findMissingFiles: async ({ body }) => ({
      missing: body.hashes as ContentHash[],
    }),
    uploadFile: async () => call("upload"),
    async fillProject({ body }) {
      if (document) throw new ApiError(409, "already-filled", "Too late")
      document = body
      call("fill")
    },
    deleteProject: async () => call("delete"),
  } as Partial<Client> as Client
  const home: ServerHome = {
    client,
    copies: openCopies(crypto.randomUUID(), { id: "1", email: "a@b.example" }),
    origin: "https://unitex.example",
    admit: async () => "ok",
    open: new Map(),
  }
  return { home, calls, id, document: () => document }
}

async function localProject() {
  const storage = openIndexedDbStorage(crypto.randomUUID())
  const bytes = new Uint8Array([1, 2, 3])
  const hash = await storage.blobs.put(bytes)
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [
      { path: "main.typ", text: "Hello" },
      { path: "a.png", blob: { hash, size: 3 } },
      {
        path: "lost.png",
        blob: { hash: hash.replace(/./g, "0") as typeof hash, size: 3 },
      },
    ],
  })
  if (!created.ok) throw new Error("Not created")
  const id = crypto.randomUUID() as ProjectId
  const { doc } = created.project
  await storage.documents.append(id, Y.encodeStateAsUpdate(doc))
  await storage.projects.put({ id, name: "Copy", createdAt: 1, updatedAt: 1 })
  return { storage, id }
}

test("copies a project with its files, the document last", async () => {
  const { storage, id } = await localProject()
  // The answer to the first attempt is lost, after the server did it.
  const server = serverWith((what) => {
    if (what === "fill") throw new TypeError("Failed to fetch")
  })
  const copy = await copyToServer(server.home, storage, id)
  expect(copy).toEqual({ id: server.id, missing: ["lost.png"] })
  expect(server.calls).toEqual(["create", "upload", "fill"])
  const opened = openStoredProject([server.document()!])
  const { view } = opened.ok ? opened.project : expect.fail("Damaged")
  expect(view.main).toMatchObject({ path: "main.typ" })
  expect(view.files.map(({ path }) => path).sort()).toEqual([
    "a.png",
    "lost.png",
    "main.typ",
  ])
})

test("leaves nothing on the server if it does not work", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { storage, id } = await localProject()
  const { home, calls } = serverWith((what) => {
    if (what === "upload") throw new ApiError(413, "too-large", "No")
  })
  await expect(copyToServer(home, storage, id)).rejects.toThrow("No")
  expect(calls).toEqual(["create", "upload", "delete"])
  expect(await storage.projects.get(id)).not.toBeNull()
})
