import {
  createProject,
  openStoredProject,
  saveVersion,
} from "@unitex/project-model"
import type {
  Bytes,
  ContentHash,
  ProjectId,
  VersionId,
} from "@unitex/project-model"
import { ApiError, type Client, type Project } from "@unitex/server-api"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openIndexedDbStorage } from "../src/indexeddb.ts"
import { openCopies } from "../src/server/copies.ts"
import { createFromTemplate } from "../src/projects.ts"
import {
  copyToServer,
  createOnServer,
  fillOnServer,
  importToServer,
} from "../src/server/new-project.ts"
import type { ServerHome } from "../src/server/server-document.ts"

/** Writes down what happens. `fail` can refuse any of it. */
function serverWith(fail: (what: string, count: number) => void = () => {}) {
  const calls: string[] = []
  /** Everything that left this device, but not the document. */
  const sent: Uint8Array[] = []
  const note = (value: unknown) =>
    sent.push(new TextEncoder().encode(JSON.stringify(value)))
  let document: Bytes | null = null
  const call = (what: string) => {
    calls.push(what)
    fail(what, calls.filter((call) => call === what).length)
  }
  const id = crypto.randomUUID() as ProjectId
  const client = {
    async createProject({ body }): Promise<Project> {
      expect(body.isUpload).toBe(true)
      note(body)
      call("create")
      return { id, name: body.name, role: "owner", createdAt: 1, updatedAt: 1 }
    },
    async findMissingFiles({ body }) {
      note(body)
      return { missing: body.hashes as ContentHash[] }
    },
    async uploadFile({ body }) {
      sent.push(body)
      call("upload")
    },
    async addVersion({ params, body }) {
      note({ params, body })
      call("version")
    },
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
  return { home, calls, sent, id, document: () => document }
}

test("creates, fills and imports LuaLaTeX projects on the server", async () => {
  const created = serverWith()
  await createOnServer(created.home, "Article", "latex")
  const filled = serverWith()
  await fillOnServer(filled.home, { id: filled.id, name: "Article" }, "latex")
  const imported = serverWith()
  const file = new File([""], "main.tex")
  Object.defineProperty(file, "webkitRelativePath", { value: "Paper/main.tex" })
  await importToServer(imported.home, { kind: "folder", files: [file] })
  for (const server of [created, filled, imported]) {
    const opened = openStoredProject([server.document()!])
    expect(opened.ok && opened.project.view.target).toMatchObject({
      engine: "lualatex",
    })
  }
})

test("keeps a saved project's compiler on this device and on upload", async () => {
  const storage = openIndexedDbStorage(crypto.randomUUID())
  const id = await createFromTemplate(storage, "Article", "latex")
  const opened = openStoredProject((await storage.documents.load(id)).updates)
  if (!opened.ok) return expect.fail("Damaged")
  const target = {
    language: "latex",
    engine: "xelatex",
    texlive: "2024",
  } as const
  opened.project.setTarget(target)
  await storage.documents.append(id, Y.encodeStateAsUpdate(opened.project.doc))
  const server = serverWith()
  await copyToServer(server.home, storage, id)
  for (const updates of [
    (await storage.documents.load(id)).updates,
    [server.document()!],
  ]) {
    const copy = openStoredProject(updates)
    expect(copy.ok && copy.project.view.target).toEqual(target)
  }
})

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
  expect(copy).toEqual({
    id: server.id,
    missing: ["lost.png"],
    lostVersions: 0,
  })
  expect(server.calls).toEqual(["create", "upload", "fill"])
  // Opening it does not download what was here.
  for await (const { hash } of storage.blobs.list()) {
    expect(await server.home.copies.storage.blobs.has(hash)).toBe(true)
  }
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

test("after a file is refused no other begins, and the project goes once", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  const { storage, id } = await localProject()
  const opened = openStoredProject((await storage.documents.load(id)).updates)
  const { project } = opened.ok ? opened : expect.fail("Damaged")
  const files = []
  for (const name of ["b", "c", "d"]) {
    const hash = await storage.blobs.put(new TextEncoder().encode(name))
    files.push({ path: `${name}.png`, blob: { hash, size: 1 } })
  }
  project.addFiles(files)
  await storage.documents.append(id, Y.encodeStateAsUpdate(project.doc))

  const { home, calls } = serverWith()
  // Two go at once. The second is refused while the first is on its way.
  let finish!: () => void
  const slow = new Promise<void>((done) => (finish = done))
  home.client.uploadFile = async () => {
    calls.push("upload")
    if (calls.filter((call) => call === "upload").length === 1) return slow
    throw new ApiError(413, "too-large", "No")
  }
  await expect(copyToServer(home, storage, id)).rejects.toThrow("No")
  finish()
  await new Promise((done) => setTimeout(done, 50))
  expect(calls).toEqual(["create", "upload", "upload", "delete"])
})

/** With text, a file and a picture that were deleted again. */
async function projectWithSecrets() {
  const { storage, id } = await localProject()
  const { updates } = await storage.documents.load(id)
  const opened = openStoredProject(updates)
  const { project } = opened.ok ? opened : expect.fail("Damaged")
  project.doc.on("update", (update: Uint8Array) => {
    void storage.documents.append(id, update)
  })
  const picture = new TextEncoder().encode("secret picture")
  const hash = await storage.blobs.put(picture)
  const main = project.fileAt("main.typ")!.id
  project.replaceContent(main, "Hello, secret text")
  project.addFiles([
    { path: "secret-name.typ", text: "secret file" },
    { path: "secret.png", blob: { hash, size: picture.length } },
  ])
  const old = await saveVersion(storage.documents, id, project, "Before")
  project.replaceContent(main, "Hello again")
  project.deleteFile(project.fileAt("secret-name.typ")!.id)
  project.deleteFile(project.fileAt("secret.png")!.id)
  await vi.waitFor(async () =>
    expect((await storage.documents.load(id)).updates).toHaveLength(6)
  )
  return { storage, id, old, hash }
}
const has = (bytes: readonly Uint8Array[], text: string) =>
  bytes.some((some) => new TextDecoder("latin1").decode(some).includes(text))

test("an upload has nothing that was deleted, unless versions are asked for", async () => {
  const { storage, id, old, hash } = await projectWithSecrets()
  // What is on this device does have it. Otherwise this would prove nothing.
  const { updates } = await storage.documents.load(id)
  expect(has(updates, "secret text")).toBe(true)
  expect(has(updates, "secret-name")).toBe(true)

  const server = serverWith()
  await copyToServer(server.home, storage, id)
  const all = [...server.sent, server.document()!]
  expect(has(all, "Hello again")).toBe(true)
  expect(has(all, "secret")).toBe(false)
  expect(has(all, hash)).toBe(false)

  const other = serverWith()
  const copy = await copyToServer(other.home, storage, id, {
    withVersions: true,
  })
  expect(copy!.lostVersions).toBe(0)
  expect(other.calls.slice(-2)).toEqual(["version", "fill"])
  for (const secret of ["secret text", "secret-name", "secret picture", old.id])
    expect(has(other.sent, secret), secret).toBe(true)
  // The text that people open is the same as without.
  expect(has([other.document()!], "secret")).toBe(false)
  // And the version opens by itself.
  const states = other.sent.map((bytes) => {
    try {
      return openStoredProject([new Uint8Array(bytes)])
    } catch {
      return null
    }
  })
  const version = states.find((state) => state?.ok)
  expect(
    version?.ok && version.project.view.files.map(({ path }) => path).sort()
  ).toEqual(["a.png", "lost.png", "main.typ", "secret-name.typ", "secret.png"])
})

test("says which files of versions are missing", async () => {
  const { storage, id, hash } = await projectWithSecrets()
  await storage.blobs.delete(hash)
  const copy = (withVersions: boolean) =>
    copyToServer(serverWith().home, storage, id, { withVersions })
  expect((await copy(false))!.missing).toEqual(["lost.png"])
  expect((await copy(true))!.missing.sort()).toEqual(["lost.png", "secret.png"])
})

test("a version that cannot be read does not stop an upload", async () => {
  const { storage, id } = await localProject()
  const version = { id: crypto.randomUUID() as VersionId, name: null }
  await storage.documents.saveVersion(
    id,
    { ...version, createdAt: 1 },
    new Uint8Array([9, 9, 9])
  )
  const { home, calls } = serverWith()
  const copy = await copyToServer(home, storage, id, { withVersions: true })
  expect(copy!.lostVersions).toBe(1)
  expect(calls).toEqual(["create", "upload", "fill"])
})
