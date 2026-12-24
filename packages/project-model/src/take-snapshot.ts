import type { Bytes, ContentHash } from "./bytes.ts"
import type { BlobReference } from "./document.ts"
import type { FileId } from "./ids.ts"
import type { ProjectPath } from "./path.ts"
import type { Project } from "./project.ts"
import type { Requirement } from "./requirement.ts"
import type {
  FileChange,
  FileContent,
  ProjectSnapshot,
  SnapshotFile,
} from "./snapshot.ts"
import type { BlobStore } from "./storage.ts"

/** Something wrong with the content behind a binary file. */
export interface BlobProblem {
  file: FileId
  path: ProjectPath
  hash: ContentHash
  /**
   * - `missing`: not in the store, perhaps because it is still uploading.
   * - `unreadable`: the store failed, or its copy is damaged.
   * - `wrong-size`: the document claims another size. The content is right.
   */
  problem: "missing" | "unreadable" | "wrong-size"
}

export type SnapshotResult =
  | {
      ok: true
      snapshot: ProjectSnapshot
      /** `missing` and `unreadable` files are not in the snapshot. */
      problems: BlobProblem[]
    }
  | {
      ok: false
      /**
       * - `meta`: this app may not read the document any more.
       * - `target`: no valid target.
       * - `main`: no main file, or its content could not be read.
       */
      problem: "meta" | "target" | "main"
      problems: BlobProblem[]
    }

/**
 * All files as they are at the moment of this call. Edits made while the binary
 * files load are not included.
 *
 * Cheap enough for every keystroke: unchanged text is the same string as last
 * time, and content that `previous` has is not loaded again. The snapshots
 * share that content, so do not change it.
 */
export async function takeSnapshot(
  project: Project,
  blobs: BlobStore,
  previous?: ProjectSnapshot
): Promise<SnapshotResult> {
  // Everything up to the first `await` runs at once.
  const { target, main, problems: found } = project.view
  const contents = readContents(project)
  const requirement = main && target && { ...target, main: main.path }

  const loaded = new Map<ContentHash, Bytes>()
  for (const { content } of previous?.files ?? []) {
    if (content.kind === "binary") loaded.set(content.hash, content.bytes)
  }
  const { files, problems } = await loadContents(contents, blobs, loaded)

  if (found.some(({ type }) => type === "meta")) {
    return { ok: false, problem: "meta", problems }
  }
  if (!target) return { ok: false, problem: "target", problems }
  if (!requirement || !files.some(({ path }) => path === requirement.main)) {
    return { ok: false, problem: "main", problems }
  }
  return { ok: true, snapshot: { requirement, files }, problems }
}

/**
 * The changes that turn `before` into `after`. Deletions come first, so that a
 * file can take the place of a folder, and the reverse.
 *
 * They do not cover the requirement. Compare it with `sameRequirement`: a
 * different one needs a new compiler session.
 */
export function diffSnapshots(
  before: ProjectSnapshot,
  after: ProjectSnapshot
): FileChange[] {
  const old = new Map(before.files.map(({ path, content }) => [path, content]))
  const writes: FileChange[] = []
  for (const { path, content } of after.files) {
    const had = old.get(path)
    old.delete(path)
    if (!had || !sameContent(had, content)) {
      writes.push({ type: "write", path, content })
    }
  }
  const deletes = Array.from(old.keys(), (path): FileChange => ({
    type: "delete",
    path,
  }))
  return [...deletes, ...writes]
}

export function sameRequirement(a: Requirement, b: Requirement): boolean {
  if (a.main !== b.main) return false
  return a.language === "latex"
    ? b.language === "latex" && a.engine === b.engine && a.texlive === b.texlive
    : b.language === "typst" && a.version === b.version
}

function sameContent(a: FileContent, b: FileContent): boolean {
  return a.kind === "text"
    ? b.kind === "text" && a.text === b.text
    : b.kind === "binary" && a.hash === b.hash
}

/** A file whose text is known and whose binary content is still a reference. */
type UnloadedFile = { id: FileId; path: ProjectPath } & (
  { text: string } | { blob: BlobReference }
)

/** Internal, with `loadContents`: `takeSnapshot` and `exportFiles` use them. */
export function readContents(project: Project): UnloadedFile[] {
  return project.view.files.map((file) =>
    file.kind === "text"
      ? { id: file.id, path: file.path, text: project.textOf(file.id)! }
      : { id: file.id, path: file.path, blob: file.blob }
  )
}

/** Content that cannot be loaded becomes a problem, never an error. */
export async function loadContents(
  contents: readonly UnloadedFile[],
  blobs: BlobStore,
  loaded: ReadonlyMap<ContentHash, Bytes> = new Map()
): Promise<{ files: SnapshotFile[]; problems: BlobProblem[] }> {
  const bytes = new Map<ContentHash, Bytes | "missing" | "unreadable">(loaded)
  const hashes = new Set<ContentHash>()
  for (const file of contents) {
    if ("blob" in file && !loaded.has(file.blob.hash))
      hashes.add(file.blob.hash)
  }
  // A few at a time: fast on a slow store, without opening every file at once.
  const queue = hashes.values()
  const work = async () => {
    for (const hash of queue) {
      try {
        bytes.set(hash, (await blobs.get(hash)) ?? "missing")
      } catch {
        bytes.set(hash, "unreadable")
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, hashes.size) }, work))

  const files: SnapshotFile[] = []
  const problems: BlobProblem[] = []
  for (const file of contents) {
    const { id, path } = file
    if ("text" in file) {
      files.push({ path, content: { kind: "text", text: file.text } })
      continue
    }
    const { hash, size } = file.blob
    const report = (problem: BlobProblem["problem"]) =>
      problems.push({ file: id, path, hash, problem })
    const content = bytes.get(hash)!
    if (typeof content === "string") {
      report(content)
      continue
    }
    if (content.length !== size) report("wrong-size")
    files.push({ path, content: { kind: "binary", hash, bytes: content } })
  }
  return { files, problems }
}
