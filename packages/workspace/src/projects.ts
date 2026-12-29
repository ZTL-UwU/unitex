import {
  createProject,
  exportFiles,
  filesInUpdates,
  importFiles,
  openStoredProject,
  parseProjectPath,
  storeImported,
  type BlobProblem,
  type BlobStore,
  type Bytes,
  type ContentHash,
  type ImportResult,
  type KeptAsBinary,
  type NewProject,
  type Project,
  type ProjectId,
  type ProjectPath,
  type ProjectStorage,
  type RawFile,
  type SkippedFile,
} from "@unitex/project-model"
import * as Y from "yjs"

import type { DeviceFile } from "./device-files.ts"
import { guessMain } from "./guess-main.ts"
import { whileClosed } from "./project-lock.ts"
import { withLeftOver } from "./server/left-over.ts"
import { newProject, type Language } from "./templates.ts"
import { packZip, unpackZip } from "./zip.ts"

/** Tells other windows, and lists in this one, that the projects changed. */
export const listChanged = () => {
  const channel = new BroadcastChannel("unitex-projects")
  channel.postMessage(null)
  channel.close()
}

export function onProjectsChanged(listener: () => void): () => void {
  const channel = new BroadcastChannel("unitex-projects")
  channel.onmessage = listener
  return () => channel.close()
}

export async function createFromTemplate(
  storage: ProjectStorage,
  name: string,
  language: Language
): Promise<ProjectId> {
  return store(storage, name, newProject(name, language))
}

/** The document first: a list entry without one could not be opened. */
async function store(
  { projects, documents }: ProjectStorage,
  name: string,
  content: NewProject
): Promise<ProjectId> {
  const id = crypto.randomUUID() as ProjectId
  await documents.append(id, documentOf(content))
  const now = Date.now()
  const record = { id, name: cleanName(name), createdAt: now, updatedAt: now }
  await projects.put(record)
  listChanged()
  return id
}

/** The whole document of a new project, as one update. */
export function documentOf(content: NewProject): Bytes {
  const created = createProject(content)
  if (!created.ok) {
    throw new Error(`Refused a new project: ${JSON.stringify(created.problem)}`)
  }
  const { doc } = created.project
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return new Uint8Array(update)
}

/** What a project can be called. The storage takes 1 to 200 characters. */
export const cleanName = (name: string) =>
  // Not in the middle of a character that takes two.
  name
    .trim()
    .slice(0, 200)
    .replace(/[\ud800-\udbff]$/, "") || "Untitled"

export type ImportSource =
  { kind: "zip"; file: File } | { kind: "folder"; files: readonly File[] }

type ImportRefusal = { ok: false } & (
  | {
      problem:
        | Extract<ImportResult, { ok: false }>["problem"]
        /** Nothing in it that could be built. */
        | "no-document"
    }
  /** `path` could be built if it were UTF-8, and nothing else could. */
  | { problem: "not-utf8"; path: ProjectPath }
)
interface Imported {
  ok: true
  name: string
  skipped: SkippedFile[]
  keptAsBinary: KeptAsBinary[]
}
export type ImportOutcome = (Imported & { id: ProjectId }) | ImportRefusal

export async function importProject(
  storage: ProjectStorage,
  source: ImportSource
): Promise<ImportOutcome> {
  const read = await readImport(source, storage.blobs)
  if (!read.ok) return read
  const { content, ...imported } = read
  return { ...imported, id: await store(storage, read.name, content) }
}

type ReadFiles = Extract<ImportResult, { ok: true }>

/** What the project is going to be. Its binary files are in `blobs` then. */
export async function readImport(
  source: ImportSource,
  blobs: BlobStore
): Promise<(Imported & { content: NewProject }) | ImportRefusal> {
  const { name, result } =
    source.kind === "zip"
      ? await readZip(source.file)
      : await readFolder(source.files)
  if (!result.ok) return result
  const guess = guessMain(result.files)
  if (!guess || guess.isFragment) {
    const unreadable = guessUnreadableMain(result)
    // Only a chapter can be read, and what it belongs to cannot.
    if (unreadable && !(guess && unreadable.isFragment)) {
      return { ok: false, problem: "not-utf8", path: unreadable.main }
    }
  }
  if (!guess) return { ok: false, problem: "no-document" }
  const files = await storeImported(result.files, blobs)
  const { skipped, keptAsBinary } = result
  const { main, target } = guess
  const content = { main, target, files }
  return { ok: true, name: cleanName(name), content, skipped, keptAsBinary }
}

/** The same among the files that are not UTF-8. */
function guessUnreadableMain({ files, keptAsBinary }: ReadFiles) {
  const paths = new Set(
    keptAsBinary.flatMap(({ path, reason }) =>
      reason === "not-utf8" ? [path] : []
    )
  )
  // Good enough for its commands, and nobody gets to see it.
  const decoder = new TextDecoder("latin1")
  return guessMain(
    files.flatMap((file) =>
      file.kind === "binary" && paths.has(file.path)
        ? [{ path: file.path, kind: "text", text: decoder.decode(file.bytes) }]
        : []
    )
  )
}

async function readZip(file: File) {
  const name = file.name.replace(/\.zip$/i, "").replace(/ \(\d+\)$/, "")
  const result = await unpackZip(new Uint8Array(await file.arrayBuffer()))
  if (result.ok) removeOuterFolder(name, result)
  return { name, result }
}

/**
 * An archive of a folder, as file managers and GitHub make them, has everything
 * in a folder with the name of the archive. Paths in the documents start inside
 * of it.
 */
function removeOuterFolder(
  name: string,
  { files, skipped, keptAsBinary }: ReadFiles
): void {
  const folder = `${name.normalize("NFC")}/`
  const inside = files.map(({ path }) =>
    path.startsWith(folder) ? parseProjectPath(path.slice(folder.length)) : null
  )
  if (!inside.every((parsed) => parsed?.ok)) return
  files.forEach((file, i) => {
    const parsed = inside[i]
    if (parsed?.ok) file.path = parsed.path
  })
  // What is said about them has to name the same files.
  const inner = <P extends string>(path: P) =>
    (path.startsWith(folder) ? path.slice(folder.length) : path) as P
  for (const file of keptAsBinary) file.path = inner(file.path)
  for (const file of skipped) {
    file.path = inner(file.path)
    if (file.reason === "clash") file.existing = inner(file.existing)
  }
}

async function readFolder(files: readonly File[]) {
  const name = files[0]?.webkitRelativePath.split("/")[0] || "Untitled"
  const result = await importFiles(
    readFiles(files, (file) =>
      file.webkitRelativePath.slice(file.webkitRelativePath.indexOf("/") + 1)
    )
  )
  return { name, result }
}

/** One after the other, so that no more is read than the limits allow. */
export async function* readFiles<T extends DeviceFile>(
  files: Iterable<T> | AsyncIterable<T>,
  pathOf: (file: T) => string,
  /** Goes on without a file that cannot be read. */
  onUnreadable?: (path: string) => void
): AsyncGenerator<RawFile> {
  for await (const file of files) {
    const path = pathOf(file)
    // Git's own files are of no use here, and there can be thousands.
    if (/(^|\/)\.git\//i.test(path)) continue
    let bytes
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
    } catch (error) {
      if (!onUnreadable) throw error
      onUnreadable(path)
      continue
    }
    yield { path, bytes }
  }
}

/** The files as a zip. What could not be read is in `problems`. */
export async function exportProject(
  project: Project,
  storage: ProjectStorage,
  /** Edits that could not be added to it. */
  leftOver: Uint8Array | null = null
): Promise<{ zip: Bytes; problems: BlobProblem[] }> {
  const { files, problems } = await exportFiles(project, storage.blobs)
  return { zip: await packZip(withLeftOver(files, leftOver)), problems }
}

/** The same for a project that is not open. Null if it cannot be. */
export async function exportStoredProject(
  id: ProjectId,
  storage: ProjectStorage
) {
  const opened = await openStored(id, storage)
  if (!opened) return null
  const result = await exportProject(opened, storage)
  opened.doc.destroy()
  return result
}

/** Null if the document is damaged, or not here. */
export async function openStored(id: ProjectId, { documents }: ProjectStorage) {
  const { updates } = await documents.load(id)
  const opened = openStoredProject(updates)
  return opened.ok ? opened.project : null
}

export async function renameProject(
  { projects }: ProjectStorage,
  id: ProjectId,
  name: string
): Promise<void> {
  const record = await projects.get(id)
  if (!record) return
  await projects.put({ ...record, name: cleanName(name) })
  listChanged()
}

/** Returns false, and deletes nothing, if a window has the project open. */
export async function deleteProject(
  storage: ProjectStorage,
  id: ProjectId
): Promise<boolean> {
  const deleted = await whileClosed(id, async () => {
    await storage.projects.delete(id)
    await storage.documents.delete(id)
  })
  if (deleted) {
    listChanged()
    // The project is gone either way. The next deletion tries again.
    await deleteUnusedFiles(storage).catch(console.warn)
  }
  return deleted
}

/** A file is stored before a document refers to it. */
const RECENT = 60 * 60 * 1000

/** Deletes the binary files that no project, and no history of one, has. */
export async function deleteUnusedFiles(
  storage: ProjectStorage,
  {
    now = Date.now(),
    deleted = new Set(),
    hasHistory = true,
  }: {
    now?: number
    /** These too if they are recent, because their project was deleted. */
    deleted?: ReadonlySet<ContentHash>
    /** Not in offline copies. */
    hasHistory?: boolean
  } = {}
): Promise<void> {
  const { projects, documents, blobs } = storage
  const unused = new Set<ContentHash>()
  for await (const { hash, storedAt } of blobs.list()) {
    if (now - storedAt > RECENT || deleted.has(hash)) unused.add(hash)
  }
  if (unused.size === 0) return
  for (const { id } of await projects.list()) {
    const { updates } = await documents.load(id)
    // Projects on a server are listed here before anyone opens them.
    if (updates.length === 0) continue
    const opened = openStoredProject(updates)
    // There is no telling what it needs.
    if (!opened.ok) return
    for (const file of opened.project.view.files) {
      if (file.kind === "binary") unused.delete(file.blob.hash)
    }
    const isWhole = opened.project.view.problems.every(
      ({ type }) => type !== "bad-entry"
    )
    opened.project.doc.destroy()
    if (!isWhole) return
    if (!hasHistory) continue
    try {
      const { parts } = await documents.loadHistory(id)
      const inHistory = filesInUpdates(parts.map(({ update }) => update))
      for (const hash of inHistory) unused.delete(hash)
    } catch (error) {
      console.warn("The history could not be read:", error)
      return
    }
  }
  for (const hash of unused) await blobs.delete(hash)
}
