import * as Y from "yjs"

import { PathIndex, settlePaths, type PlacedFile } from "./clash.ts"
import {
  blobReferenceSchema,
  DOCUMENT_SCHEMA_VERSION,
  documentMaps,
  type BlobReference,
} from "./document.ts"
import { fileIdSchema, type FileId } from "./ids.ts"
import { parseProjectPath, type PathProblem, type ProjectPath } from "./path.ts"
import { targetSchema, type Target } from "./requirement.ts"
import { toDocumentText } from "./text.ts"

/** Why a document cannot be opened. */
export type OpenProblem =
  /** The stored updates are not Yjs updates. */
  | { type: "damaged" }
  /** Nothing in `meta`. Before the first sync, a document looks like this. */
  | { type: "no-meta" }
  /** No usable schema version, so there is no telling what the rest means. */
  | { type: "invalid-meta" }
  /** Made by a later app. This one needs an update. */
  | { type: "newer-schema"; schemaVersion: number }

interface FileBase {
  id: FileId
  /** Where the file is shown and compiled. No two files clash. */
  path: ProjectPath
}
export interface TextFile extends FileBase {
  kind: "text"
  /**
   * For an editor to bind to. Another object with the same ID replaces it when
   * someone restores a version after the file was deleted.
   */
  text: Y.Text
}
export interface BinaryFile extends FileBase {
  kind: "binary"
  /** Its size is a claim, and the content may be missing from the store. */
  blob: BlobReference
}
/** Do not change one. The same object comes back until the file changes. */
export type ProjectFile = Readonly<TextFile> | Readonly<BinaryFile>

/** Something wrong in the document. None of it stops the rest from working. */
export type ProjectProblem =
  /** Someone broke the schema version after the project was opened. */
  | { type: "meta"; problem: OpenProblem }
  /** No valid target. Nothing can be built until someone chooses one. */
  | { type: "no-target" }
  /** `main` names no usable file, for example because it was deleted. */
  | { type: "no-main" }
  /** Two files want one path, or one wants the path of a folder. */
  | {
      type: "clash"
      file: FileId
      /** What the document says. The file is shown at another path. */
      stored: ProjectPath
      /** The file that has the path, or one inside the folder. */
      gaveWayTo: FileId
    }
  /** An entry that was left out. Pass `key` to `deleteFile` to remove it. */
  | {
      type: "bad-entry"
      key: string
      /**
       * - `id`: the key is not a file ID.
       * - `shape`: not a file, unknown keys, or not exactly one content.
       * - `path`: `parseProjectPath` refuses it.
       * - `content`: a bad blob reference, or text with objects inside.
       */
      reason: "id" | "shape" | "path" | "content"
    }

/** What is in the document, checked. */
export interface ProjectView {
  /** Null if someone broke it. */
  readonly target: Target | null
  readonly main: ProjectFile | null
  /** Sorted by path. Folders exist only as parts of these paths. */
  readonly files: readonly ProjectFile[]
  readonly problems: readonly ProjectProblem[]
}

export interface ProjectChange {
  /** `project.view` is a new object: files, paths, target, main or problems. */
  view: boolean
  /** Files whose text changed, by anyone. */
  texts: ReadonlySet<FileId>
}

/** Text gets LF line endings. Store a blob's content before referring to it. */
export type NewFile =
  { path: string; text: string } | { path: string; blob: BlobReference }

/** Why nothing was changed. */
export type OperationProblem =
  | { type: "path"; path: string; problem: PathProblem }
  /** `path` cannot exist together with the file at `existing`. */
  | { type: "clash"; path: ProjectPath; existing: ProjectPath }
  /** No such file or folder. Someone may just have deleted it. */
  | { type: "not-found" }
  /** Text for a binary file, or the reverse. Delete it and add a new one. */
  | { type: "wrong-kind" }
  /** A folder cannot move into itself. */
  | { type: "into-itself" }
  /** `meta` no longer says that this app may change the document. */
  | { type: "document"; problem: OpenProblem }

export type OperationResult =
  { ok: true } | { ok: false; problem: OperationProblem }

type GoodEntry =
  | { kind: "text"; path: ProjectPath; text: Y.Text; content: string }
  | { kind: "binary"; path: ProjectPath; blob: BlobReference }
type BadEntryProblem = Extract<ProjectProblem, { type: "bad-entry" }>
type Entry = GoodEntry | { kind: "bad"; problem: BadEntryProblem }

/**
 * One open project: a checked view of its Yjs document, and the operations.
 *
 * Every operation is one transaction with the `Project` as its origin, and does
 * either everything or nothing. To group several, call them in `doc.transact`.
 *
 * When people change the same thing at the same moment:
 *
 * - **Delete against edit or rename:** the delete wins. An editor that had the
 *   file open still holds its text and can offer to add it as a new file.
 * - **Delete or rename of a folder against a file added to it:** the operation
 *   covers the files its author saw. The new file stays, and so its folder.
 * - **Two renames of one file:** one of them wins, the same for everyone. A
 *   folder's files are renamed one by one, so parts of two different renames
 *   can both apply.
 * - **Two files with one path:** both stay. See `settlePaths` in `clash.ts`.
 * - **Main file deleted:** no other file takes over. `main` is null until
 *   someone chooses.
 */
export class Project {
  readonly doc: Y.Doc
  private readonly meta: Y.Map<unknown>
  private readonly files: Y.Map<unknown>

  /** Every entry of `files`, as last read. */
  private readonly entries = new Map<string, Entry>()
  private placed = new Map<FileId, PlacedFile>()
  private byId = new Map<FileId, ProjectFile>()
  private current: ProjectView

  /** Keys of `files` to read again. */
  private readonly stale = new Set<string>()
  private staleMeta = false

  private readonly listeners = new Set<(change: ProjectChange) => void>()
  private reported: ProjectView
  private changedTexts = new Set<FileId>()

  /** Use `openProject`, `openStoredProject` or `createProject`. */
  constructor(doc: Y.Doc) {
    this.doc = doc
    this.meta = doc.getMap(documentMaps.meta)
    this.files = doc.getMap(documentMaps.files)
    for (const key of this.files.keys()) this.stale.add(key)
    this.readEntries()
    this.placed = settlePaths(this.storedPaths())
    this.current = this.buildView()
    this.reported = this.current
    this.changedTexts.clear()

    this.meta.observeDeep(this.onMeta)
    this.files.observeDeep(this.onFiles)
    doc.on("afterTransaction", this.onTransaction)
  }

  /** Stops watching. The `Y.Doc` stays with whoever made it. */
  close(): void {
    this.meta.unobserveDeep(this.onMeta)
    this.files.unobserveDeep(this.onFiles)
    this.doc.off("afterTransaction", this.onTransaction)
    this.listeners.clear()
  }

  /** The same object until something in it changes. */
  get view(): ProjectView {
    this.refresh()
    return this.current
  }

  file(id: FileId): ProjectFile | null {
    this.refresh()
    return this.byId.get(id) ?? null
  }

  /** The file at exactly this path, as `view` shows it. */
  fileAt(path: string): ProjectFile | null {
    return this.view.files.find((file) => file.path === path) ?? null
  }

  /** A text file's content, kept until it changes. Null for other files. */
  textOf(id: FileId): string | null {
    this.refresh()
    const entry = this.entries.get(id)
    return entry?.kind === "text" ? entry.content : null
  }

  /** Calls back once after each transaction that changed something. */
  onChange(listener: (change: ProjectChange) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---- Operations ----

  /** Adds all of the files or, if one cannot be added, none. */
  addFiles(
    files: readonly NewFile[]
  ): { ok: true; ids: FileId[] } | { ok: false; problem: OperationProblem } {
    const wanted = new Map<FileId, ProjectPath>()
    const contents = new Map<FileId, Y.Text | BlobReference>()
    for (const file of files) {
      const parsed = parseProjectPath(file.path)
      if (!parsed.ok) return badPath(file.path, parsed.problem)
      const id = crypto.randomUUID() as FileId
      wanted.set(id, parsed.path)
      contents.set(
        id,
        "text" in file
          ? new Y.Text(toDocumentText(file.text))
          : blobReferenceSchema.parse(file.blob)
      )
    }
    const problem = this.refusal() ?? this.findClash(wanted)
    if (problem) return { ok: false, problem }

    this.write(wanted.keys(), () => {
      for (const [id, path] of wanted) {
        this.writeEntry(id, path, contents.get(id)!)
      }
    })
    return { ok: true, ids: [...wanted.keys()] }
  }

  /** Renames or moves: `path` is the whole new path. */
  renameFile(id: FileId, path: string): OperationResult {
    if (!this.file(id)) return failed({ type: "not-found" })
    const parsed = parseProjectPath(path)
    if (!parsed.ok) return badPath(path, parsed.problem)
    return this.setPaths(new Map([[id, parsed.path]]))
  }

  /**
   * Renames or moves a folder with everything that is shown in it. It may merge
   * into an existing folder if no files clash.
   */
  renameFolder(from: string, to: string): OperationResult {
    const files = this.filesIn(from)
    if (files.length === 0) return failed({ type: "not-found" })
    const parsed = parseProjectPath(to)
    if (!parsed.ok) return badPath(to, parsed.problem)
    const folder = from.normalize("NFC")
    if (parsed.path.startsWith(`${folder}/`)) {
      return failed({ type: "into-itself" })
    }

    const wanted = new Map<FileId, ProjectPath>()
    for (const { id, path } of files) {
      const moved = parsed.path + path.slice(folder.length)
      const result = parseProjectPath(moved)
      if (!result.ok) return badPath(moved, result.problem)
      wanted.set(id, result.path)
    }
    return this.setPaths(wanted)
  }

  /** Takes a file's ID, or the key of an entry that `view` left out. */
  deleteFile(key: string): OperationResult {
    this.refresh()
    if (!this.entries.has(key)) return failed({ type: "not-found" })
    return this.deleteKeys([key])
  }

  /** Deletes everything that is shown in the folder. */
  deleteFolder(path: string): OperationResult {
    const files = this.filesIn(path)
    if (files.length === 0) return failed({ type: "not-found" })
    return this.deleteKeys(files.map((file) => file.id))
  }

  /**
   * Replaces a file's whole content, as when importing a newer version of it.
   * Text changes only where it differs, so that carets elsewhere stay put.
   */
  replaceContent(id: FileId, content: string | BlobReference): OperationResult {
    const file = this.file(id)
    if (!file) return failed({ type: "not-found" })
    if ((file.kind === "text") !== (typeof content === "string")) {
      return failed({ type: "wrong-kind" })
    }
    const problem = this.refusal()
    if (problem) return failed(problem)
    if (typeof content !== "string")
      content = blobReferenceSchema.parse(content)
    this.write([id], () => {
      if (file.kind === "text") {
        replaceText(file.text, toDocumentText(content as string))
      } else this.entryMap(id).set("blob", content)
    })
    return { ok: true }
  }

  setMain(id: FileId): OperationResult {
    const problem = this.refusal()
    if (problem) return failed(problem)
    if (!this.file(id)) return failed({ type: "not-found" })
    return this.setMeta("main", id)
  }

  setTarget(target: Target): OperationResult {
    const problem = this.refusal()
    if (problem) return failed(problem)
    return this.setMeta("target", targetSchema.parse(target))
  }

  /**
   * Makes this project the same as another copy of it, as an edit on top of
   * what is there. Files that are in both keep their identity, and text changes
   * only where it differs. Files the other copy does not have are deleted.
   *
   * `only` limits it to some files, and says whether the target and the main
   * file change too. Then it fails if one of them would clash with a file that
   * stays as it is: `existing` is where that one is now. If the main file goes
   * away, that of the other copy takes over if it is there.
   */
  restoreFrom(
    other: Project,
    only?: { files: ReadonlySet<FileId>; settings: boolean }
  ): OperationResult {
    this.refresh()
    other.refresh()
    const problem = this.refusal()
    if (problem) return failed(problem)

    const keys =
      only?.files ?? new Set([...this.entries.keys(), ...other.entries.keys()])
    const paths = this.storedPaths()
    const pathsThen = other.storedPaths()
    for (const key of keys as ReadonlySet<FileId>) {
      const theirs = other.placed.get(key)
      if (!theirs) paths.delete(key)
      else {
        // One that gave way to a file that stays as it is needs a name of its
        // own, or the clash would come back.
        const { path, gaveWayTo } = theirs
        const isAlone = gaveWayTo !== null && !keys.has(gaveWayTo)
        paths.set(key, isAlone ? path : pathsThen.get(key)!)
      }
    }
    const clash = this.findRestoredClash(other, keys, paths)
    if (clash) return failed(clash)

    this.write(keys, () => {
      // A copy that has no valid one leaves ours.
      const { target, main } = other.current
      const settings = only?.settings ?? true
      const ours = this.current.main
      const isMainGone = ours !== null && !paths.has(ours.id)
      if (settings && target) this.setMeta("target", target)
      // Someone may have deleted it since.
      if ((settings || isMainGone) && main && paths.has(main.id))
        this.setMeta("main", main.id)
      for (const key of keys) {
        const theirs = other.entries.get(key)
        const ours = this.entries.get(key)
        const path = paths.get(key as FileId)
        if (!theirs || theirs.kind === "bad" || path === undefined) {
          this.files.delete(key)
        } else if (ours?.kind !== theirs.kind) {
          const content =
            theirs.kind === "text" ? new Y.Text(theirs.content) : theirs.blob
          this.writeEntry(key, path, content)
        } else {
          if (ours.path !== path) this.entryMap(key).set("path", path)
          if (ours.kind === "text" && theirs.kind === "text") {
            replaceText(ours.text, theirs.content)
          } else if (ours.kind === "binary" && theirs.kind === "binary") {
            if (!sameValue(ours.blob, theirs.blob)) {
              this.entryMap(key).set("blob", theirs.blob)
            }
          }
        }
      }
    })
    return { ok: true }
  }

  private write(keys: Iterable<string>, change: () => void): void {
    this.doc.transact(change, this)
    // Inside a caller's transaction, Yjs reports changes only at the end.
    for (const key of keys) this.stale.add(key)
  }

  private writeEntry(
    key: string,
    path: ProjectPath,
    content: Y.Text | BlobReference
  ): void {
    const entry = new Y.Map<unknown>()
    entry.set("path", path)
    if (content instanceof Y.Text) entry.set("text", content)
    else entry.set("blob", content)
    this.files.set(key, entry)
  }

  /** Only for keys whose entry was read and found good. */
  private entryMap(key: string): Y.Map<unknown> {
    return this.files.get(key) as Y.Map<unknown>
  }

  private setPaths(wanted: Map<FileId, ProjectPath>): OperationResult {
    const problem = this.refusal() ?? this.findClash(wanted)
    if (problem) return failed(problem)
    const stored = this.storedPaths()
    const changed = [...wanted].filter(([id, path]) => stored.get(id) !== path)
    if (changed.length > 0) {
      this.write(wanted.keys(), () => {
        for (const [id, path] of changed) this.entryMap(id).set("path", path)
      })
    }
    return { ok: true }
  }

  private deleteKeys(keys: string[]): OperationResult {
    const problem = this.refusal()
    if (problem) return failed(problem)
    this.write(keys, () => {
      for (const key of keys) this.files.delete(key)
    })
    return { ok: true }
  }

  private setMeta(key: "main" | "target", value: unknown): OperationResult {
    if (!sameValue(this.meta.get(key), value)) {
      this.doc.transact(() => this.meta.set(key, value), this)
      this.staleMeta = true
    }
    return { ok: true }
  }

  /**
   * Only the schema version decides whether changes are allowed. A target or
   * main file that someone broke can be chosen again.
   */
  private refusal(): OperationProblem | null {
    const problem = checkSchemaVersion(this.meta)
    return problem && { type: "document", problem }
  }

  /** What would clash if these files, new or old, had these paths. */
  private findClash(
    wanted: ReadonlyMap<FileId, ProjectPath>
  ): OperationProblem | null {
    this.refresh()
    const stored = this.storedPaths()
    for (const [id, path] of wanted) stored.set(id, path)
    const after = settlePaths(stored)

    const index = new PathIndex()
    for (const path of wanted.values()) index.add(path)

    for (const [id, { path, gaveWayTo }] of after) {
      if (gaveWayTo === null) continue
      const own = wanted.get(id)
      if (own !== undefined) {
        const existing = after.get(gaveWayTo)!.path
        return { type: "clash", path: own, existing }
      }
      // Nor may a file that nobody touched lose the place it is shown at.
      const before = this.placed.get(id)!.path
      const cause = path !== before && index.findClash(before)
      if (cause) return { type: "clash", path: cause, existing: before }
    }
    return null
  }

  /**
   * What would be shown at another place than it was: restored files than in the
   * other copy, all others than now. A clash that both files were in may stay
   * or come back.
   */
  private findRestoredClash(
    other: Project,
    restored: ReadonlySet<string>,
    paths: ReadonlyMap<FileId, ProjectPath>
  ): OperationProblem | null {
    const after = settlePaths(paths)
    for (const [id, { path, gaveWayTo }] of after) {
      if (gaveWayTo === null) continue
      const isRestored = restored.has(id)
      const before = (isRestored ? other : this).placed.get(id)!.path
      if (path === before && (!isRestored || restored.has(gaveWayTo))) continue
      const winner = after.get(gaveWayTo)!.path
      return isRestored
        ? {
            type: "clash",
            path: paths.get(id)!,
            existing: restored.has(gaveWayTo)
              ? winner
              : this.placed.get(gaveWayTo)!.path,
          }
        : { type: "clash", path: winner, existing: before }
    }
    return null
  }

  private filesIn(folder: string): ProjectFile[] {
    const start = `${folder.normalize("NFC")}/`
    return this.view.files.filter((file) => file.path.startsWith(start))
  }

  // ---- Reading ----

  private readonly onMeta = () => {
    this.staleMeta = true
  }

  private readonly onFiles = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const event of events) {
      if (event.target === this.files) {
        // Null stands for list items, which do not belong in a map.
        for (const key of (event as unknown as Y.YMapEvent<unknown>)
          .keysChanged as Set<string | null>) {
          if (key !== null) this.stale.add(key)
        }
      } else this.stale.add(String(event.path[0]))
    }
  }

  private readonly onTransaction = () => {
    this.refresh()
    const view = this.current !== this.reported
    const texts = this.changedTexts
    if (!view && texts.size === 0) return
    this.reported = this.current
    this.changedTexts = new Set()
    for (const listener of [...this.listeners]) listener({ view, texts })
  }

  private refresh(): void {
    if (this.stale.size === 0 && !this.staleMeta) return
    const changed = this.readEntries()
    if (!changed && !this.staleMeta) return
    this.staleMeta = false
    if (changed) this.placed = settlePaths(this.storedPaths())
    this.current = this.buildView()
  }

  /** Reads stale entries. Returns whether more than text changed. */
  private readEntries(): boolean {
    let changed = false
    for (const key of this.stale) {
      const before = this.entries.get(key)
      const after = this.files.has(key)
        ? readEntry(key, this.files.get(key))
        : undefined
      if (after) this.entries.set(key, after)
      else this.entries.delete(key)
      if (!sameEntry(before, after)) changed = true
      else if (
        before?.kind === "text" &&
        after?.kind === "text" &&
        before.content !== after.content
      ) {
        this.changedTexts.add(key as FileId)
      }
    }
    this.stale.clear()
    return changed
  }

  private storedPaths(): Map<FileId, ProjectPath> {
    const paths = new Map<FileId, ProjectPath>()
    for (const [key, entry] of this.entries) {
      if (entry.kind !== "bad") paths.set(key as FileId, entry.path)
    }
    return paths
  }

  private buildView(): ProjectView {
    const problems: ProjectProblem[] = []
    const metaProblem = checkSchemaVersion(this.meta)
    if (metaProblem) problems.push({ type: "meta", problem: metaProblem })

    const byId = new Map<FileId, ProjectFile>()
    // By key, because the order of a Yjs map differs between machines.
    for (const key of [...this.entries.keys()].sort()) {
      const entry = this.entries.get(key)!
      if (entry.kind === "bad") {
        problems.push(entry.problem)
        continue
      }
      const id = key as FileId
      const { path, gaveWayTo } = this.placed.get(id)!
      if (gaveWayTo !== null) {
        problems.push({
          type: "clash",
          file: id,
          stored: entry.path,
          gaveWayTo,
        })
      }
      const file: ProjectFile =
        entry.kind === "text"
          ? { id, path, kind: "text", text: entry.text }
          : { id, path, kind: "binary", blob: entry.blob }
      const old = this.byId.get(id)
      byId.set(id, old && sameFile(old, file) ? old : file)
    }
    this.byId = byId

    const target = targetSchema.safeParse(this.meta.get("target"))
    const main = byId.get(this.meta.get("main") as FileId) ?? null
    if (!target.success) problems.push({ type: "no-target" })
    if (!main) problems.push({ type: "no-main" })
    return {
      target: target.success ? target.data : null,
      main,
      files: [...byId.values()].sort((a, b) => (a.path < b.path ? -1 : 1)),
      problems,
    }
  }
}

export type OpenResult =
  { ok: true; project: Project } | { ok: false; problem: OpenProblem }

/**
 * Opens a document that has its first content. Wait for the first sync before
 * this: `meta` is never filled in here, because its creator did that.
 *
 * A bad target or main file does not stop it, or one collaborator could lock
 * everyone out. `view.problems` tells, and someone can choose again.
 */
export function openProject(doc: Y.Doc): OpenResult {
  const problem = checkSchemaVersion(doc.getMap(documentMaps.meta))
  return problem
    ? { ok: false, problem }
    : { ok: true, project: new Project(doc) }
}

/** Opens what `DocumentStore.load` returned. */
export function openStoredProject(updates: readonly Uint8Array[]): OpenResult {
  const doc = new Y.Doc()
  try {
    doc.transact(() => {
      for (const update of updates) Y.applyUpdate(doc, update)
    })
  } catch {
    return { ok: false, problem: { type: "damaged" } }
  }
  return openProject(doc)
}

export interface NewProject {
  target: Target
  /** The path of one of `files`. */
  main: string
  files: readonly NewFile[]
}

/**
 * Makes a new document. Store `Y.encodeStateAsUpdate(project.doc)` before
 * anyone else gets it. Refuses as `not-found` if no file has the main path.
 */
export function createProject({
  target,
  main,
  files,
}: NewProject):
  { ok: true; project: Project } | { ok: false; problem: OperationProblem } {
  const parsed = parseProjectPath(main)
  if (!parsed.ok) return badPath(main, parsed.problem)

  const doc = new Y.Doc()
  return doc.transact(() => {
    doc.getMap(documentMaps.meta).set("schemaVersion", DOCUMENT_SCHEMA_VERSION)
    const project = new Project(doc)
    project.setTarget(target)
    const added = project.addFiles(files)
    if (!added.ok) return added
    const file = project.fileAt(parsed.path)
    if (!file) return failed({ type: "not-found" })
    project.setMain(file.id)
    return { ok: true, project }
  })
}

const failed = (problem: OperationProblem) => ({ ok: false, problem }) as const
const badPath = (path: string, problem: PathProblem) =>
  failed({ type: "path", path, problem })

/** Unknown keys in `meta` are never read, so they are no reason to refuse. */
function checkSchemaVersion(meta: Y.Map<unknown>): OpenProblem | null {
  if (meta.size === 0) return { type: "no-meta" }
  const schemaVersion = meta.get("schemaVersion")
  if (!Number.isSafeInteger(schemaVersion) || Number(schemaVersion) < 1) {
    return { type: "invalid-meta" }
  }
  return Number(schemaVersion) > DOCUMENT_SCHEMA_VERSION
    ? { type: "newer-schema", schemaVersion: Number(schemaVersion) }
    : null
}

/** The checks of `documentFileSchema`, without copying every text. */
function readEntry(key: string, value: unknown): Entry {
  const bad = (reason: BadEntryProblem["reason"]): Entry => ({
    kind: "bad",
    problem: { type: "bad-entry", key, reason },
  })
  if (!fileIdSchema.safeParse(key).success) return bad("id")
  if (!(value instanceof Y.Map)) return bad("shape")
  const has = (name: string) => value.has(name)
  if (value.size !== 2 || !has("path") || has("text") === has("blob")) {
    return bad("shape")
  }

  const path: unknown = value.get("path")
  const parsed = typeof path === "string" && parseProjectPath(path)
  if (!parsed || !parsed.ok) return bad("path")

  if (has("blob")) {
    const blob = blobReferenceSchema.safeParse(value.get("blob"))
    if (!blob.success) return bad("content")
    return { kind: "binary", path: parsed.path, blob: blob.data }
  }
  const text: unknown = value.get("text")
  if (!(text instanceof Y.Text) || text instanceof Y.XmlText) {
    return bad("content")
  }
  // An embedded object counts as one character but is not in the string, so
  // every offset after it would be wrong.
  const content = text.toString()
  if (content.length !== text.length) return bad("content")
  return { kind: "text", path: parsed.path, text, content }
}

/** Whether two readings differ in nothing but text. */
function sameEntry(a: Entry | undefined, b: Entry | undefined): boolean {
  if (!a || !b) return a === b
  if (a.kind === "bad") {
    return b.kind === "bad" && a.problem.reason === b.problem.reason
  }
  return b.kind !== "bad" && sameFile(a, b)
}

/** Compares path and content, but not the text itself. */
function sameFile(
  a: ProjectFile | GoodEntry,
  b: ProjectFile | GoodEntry
): boolean {
  if (a.path !== b.path) return false
  return a.kind === "text"
    ? b.kind === "text" && a.text === b.text
    : b.kind === "binary" && sameValue(a.blob, b.blob)
}

/** Compares plain values as they are in the document. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
  const left = Object.entries(a)
  return (
    left.length === Object.keys(b).length &&
    left.every(([key, value]) => (b as Record<string, unknown>)[key] === value)
  )
}

/** Replaces what lies between the common start and the common end. */
function replaceText(text: Y.Text, wanted: string): void {
  const old = text.toString()
  if (old === wanted) return
  const shorter = Math.min(old.length, wanted.length)
  let start = 0
  while (start < shorter && old[start] === wanted[start]) start++
  let end = 0
  while (
    end < shorter - start &&
    old[old.length - 1 - end] === wanted[wanted.length - 1 - end]
  ) {
    end++
  }
  // Yjs turns both halves of a divided surrogate pair into U+FFFD.
  if (start > 0 && /[\ud800-\udbff]/.test(old[start - 1]!)) start--
  if (end > 0 && /[\udc00-\udfff]/.test(old[old.length - end]!)) end--

  const inserted = wanted.slice(start, wanted.length - end)
  if (old.length > start + end) text.delete(start, old.length - start - end)
  if (inserted) text.insert(start, inserted)
}

// Neither DOM nor Node types here. Both provide this, browsers only on HTTPS
// and on localhost.
declare const crypto: { randomUUID(): string }
