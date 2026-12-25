import {
  createProject,
  hashContent,
  openStoredProject,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type Project as OpenedProject,
  type ProjectId,
  type ProjectPath,
  type ProjectStorage,
  type SavedVersion,
} from "@unitex/project-model"
import { ApiError, type Project } from "@unitex/server-api"
import * as Y from "yjs"

import { whenUploadsAllow } from "../project-lock.ts"
import {
  documentOf,
  openStored,
  readImport,
  type ImportOutcome,
  type ImportSource,
} from "../projects.ts"
import { defaultTarget, newProject, type Language } from "../templates.ts"
import type { ServerHome } from "./server-document.ts"

/** Waits between attempts to send one part of a new project. */
const WAITS_MS = [1000, 3000]

/** Creates a project on the server, with the start of a document in it. */
export async function createOnServer(
  home: ServerHome,
  name: string,
  language: Language
): Promise<ProjectId> {
  const document = documentOf(newProject(name, language))
  return (await create(home, name, document, new Map())).id
}

/** For a project that was created and never got its first content. */
export async function fillOnServer(
  { client }: ServerHome,
  { id, name }: Pick<Project, "id" | "name">,
  language: Language
): Promise<void> {
  try {
    const body = documentOf(newProject(name, language))
    await client.fillProject({ params: { project: id }, body })
  } catch (error) {
    // Someone else was faster, so theirs is the one that opens now.
    if (!isAlreadyFilled(error)) throw error
  }
}

export async function importToServer(
  home: ServerHome,
  source: ImportSource
): Promise<ImportOutcome> {
  const files = new Map<ContentHash, Bytes>()
  const read = await readImport(source, blobsIn(files))
  if (!read.ok) return read
  const { content, ...imported } = read
  const { id } = await create(home, read.name, documentOf(content), files)
  return { ...imported, id }
}

export interface Upload {
  id: ProjectId
  /** Files that are not on this device either, also of its versions. */
  missing: ProjectPath[]
  /** Saved versions that cannot be read, so they stayed out. */
  lostVersions: number
}

/**
 * Copies a project of this device. The copy starts anew, without anything that
 * was deleted. The original is not touched. Null if it cannot be read.
 */
export async function copyToServer(
  home: ServerHome,
  storage: ProjectStorage,
  id: ProjectId,
  /**
   * Also its saved versions, each as it was then. They can have what someone
   * deleted later, so only a person decides this.
   */
  { withVersions = false } = {}
): Promise<Upload | null> {
  const [record, original] = await Promise.all([
    storage.projects.get(id),
    openStored(id, storage),
  ])
  if (!record || !original) return null
  const current = await freshCopy(original, storage.blobs)
  if (!current) return null
  const { document, files } = current
  const missing = new Set(current.missing)
  let lostVersions = 0
  async function* versions() {
    for (const version of await storage.documents.listVersions(id)) {
      const state = await storage.documents.loadVersion(id, version.id)
      const opened = state && openStoredProject([state])
      const copy = opened?.ok
        ? await freshCopy(opened.project, storage.blobs)
        : null
      for (const path of copy?.missing ?? []) missing.add(path)
      if (copy) yield { version, copy }
      else lostVersions++
    }
  }
  const copy = await create(
    home,
    record.name,
    document,
    files,
    withVersions ? versions() : undefined
  )
  return { id: copy.id, missing: [...missing], lostVersions }
}

/** What to send in place of a project whose document remembers too much. */
interface FreshCopy {
  document: Bytes
  files: Map<ContentHash, Bytes>
  missing: ProjectPath[]
}

/** Closes `original`. Null if it has something that no new project can have. */
async function freshCopy(
  original: OpenedProject,
  blobs: BlobStore
): Promise<FreshCopy | null> {
  const files = new Map<ContentHash, Bytes>()
  const missing: ProjectPath[] = []
  for (const file of original.view.files) {
    if (file.kind === "text") continue
    const { hash } = file.blob
    const bytes = await blobs.get(hash).catch(() => null)
    if (bytes) files.set(hash, bytes)
    else missing.push(file.path)
  }
  const main = "main"
  const created = createProject({
    target: defaultTarget("latex"),
    main,
    files: [{ path: main, text: "" }],
  })
  if (!created.ok) throw new Error("A new project was refused")
  const restored = created.project.restoreFrom(original)
  original.doc.destroy()
  if (!restored.ok) return null
  const document = new Uint8Array(Y.encodeStateAsUpdate(created.project.doc))
  created.project.doc.destroy()
  return { document, files, missing }
}

/**
 * The document comes last, so nobody ever opens half of a project, and until
 * then the server lists it nowhere. If anything fails, nothing stays there.
 */
async function create(
  { client, copies }: ServerHome,
  name: string,
  document: Bytes,
  files: ReadonlyMap<ContentHash, Bytes>,
  versions?: AsyncIterable<{ version: SavedVersion; copy: FreshCopy }>
): Promise<Project> {
  const project = await client.createProject({ body: { name, isUpload: true } })
  const params = { project: project.id }

  async function send(files: ReadonlyMap<ContentHash, Bytes>) {
    if (files.size === 0) return
    const hashes = [...files.keys()]
    const { missing } = await persist(() =>
      client.findMissingFiles({ params, body: { hashes } })
    )
    const waiting = [...missing]
    let hasFailed = false
    const sendSome = async () => {
      while (waiting.length > 0 && !hasFailed) {
        const hash = waiting.shift()!
        await whenUploadsAllow(copies.name, () =>
          persist(() =>
            client.uploadFile({
              params: { ...params, hash },
              body: files.get(hash)!,
            })
          )
        ).catch((error: unknown) => {
          hasFailed = true
          throw error
        })
      }
    }
    await Promise.all([sendSome(), sendSome()])
  }

  try {
    await send(files)
    for await (const { version, copy } of versions ?? []) {
      const state = await hashContent(copy.document)
      await send(new Map([...copy.files, [state, copy.document]]))
      const { id, ...about } = version
      await persist(() =>
        client.addVersion({
          params: { ...params, version: id },
          body: { ...about, state },
        })
      )
    }
    let isFirst = true
    await persist(async () => {
      try {
        await client.fillProject({ params, body: document })
      } catch (error) {
        // The attempt before worked, and only its answer was lost.
        if (isFirst || !isAlreadyFilled(error)) throw error
      } finally {
        isFirst = false
      }
    })
  } catch (error) {
    await client.deleteProject({ params }).catch(console.warn)
    throw error
  }
  // Then opening it does not download them again.
  for (const bytes of files.values()) {
    await copies.storage.blobs.put(bytes).catch(console.warn)
  }
  return project
}

const isAlreadyFilled = (error: unknown) =>
  error instanceof ApiError && error.code === "already-filled"

/** Tries again unless the server refused it for good. */
async function persist<T>(work: () => Promise<T>): Promise<T> {
  for (const wait of WAITS_MS) {
    try {
      return await work()
    } catch (error) {
      const isRefused =
        error instanceof ApiError &&
        error.status < 500 &&
        error.code !== "too-many-requests"
      if (isRefused) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
  return work()
}

/** Files that are in memory only until the server has them. */
const blobsIn = (files: Map<ContentHash, Bytes>): BlobStore => ({
  async put(bytes) {
    const hash = await hashContent(bytes)
    files.set(hash, new Uint8Array(bytes))
    return hash
  },
  get: async (hash) => files.get(hash) ?? null,
  has: async (hash) => files.has(hash),
  delete: async (hash) => void files.delete(hash),
  // eslint-disable-next-line require-yield
  async *list() {
    throw new Error("Not needed for an import")
  },
})
