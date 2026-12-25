import { lstat, readdir } from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"

import {
  hashContent,
  IMPORT_LIMITS,
  pathClashKey,
  type Bytes,
  type ContentHash,
  type FileChange,
  type FileContent,
  type ProjectPath,
  type SnapshotFile,
} from "@unitex/project-model"

import {
  discard,
  hashOf,
  look,
  OwnNames,
  put,
  readFile,
  remove,
  removeEmpty,
  type Found,
} from "./files.ts"
import { whySkipped, type SkipReason } from "./names.ts"
import type { FolderProblem } from "./open.ts"
import { BlockedError, Place } from "./place.ts"
import {
  codeOf,
  diskProblem,
  isRecordsError,
  recordsProblem,
  type DiskProblem,
} from "./problems.ts"
import type { Entry, FolderRow, Records } from "./records.ts"

/** A file that is not as we left it. It stays as it is until `settle`. */
export interface Conflict {
  path: ProjectPath
  /**
   * - `changed`: has another content than we wrote.
   * - `deleted`: is gone.
   * - `foreign`: was there before us, with another content than the project's.
   *   Or with the same, and the project has deleted it.
   * - `blocked`: a link, a folder or a device is there, or in place of a folder
   *   on the way. `settle` does not help. Someone has to move it away.
   */
  kind: "changed" | "deleted" | "foreign" | "blocked"
  /** The version that is there, for `settle`. Null if there is no file. */
  found: ContentHash | null
  /** The project has no such file any more, so it would be deleted. */
  deleting: boolean
}

export interface WriteReport {
  /**
   * Conflicts of the files that changed in the project, and all that were found
   * since the folder was opened and are still there. Only `check` finds changes
   * to the other files.
   */
  conflicts: Conflict[]
  /** Files that are not written because of their paths. */
  skipped: { path: ProjectPath; reason: SkipReason }[]
  /** The next write tries these again. */
  failed: { path: ProjectPath; problem: DiskProblem }[]
}

/** The folder could not be used at all. Opening it again tells more. */
type Failure = {
  ok: false
  /** `closed`: the call came after `close`, or waited behind it. */
  problem: Exclude<FolderProblem, "taken"> | "closed"
}
/** `ok` means that the folder could be used. Look at the lists too. */
export type WriteResult = ({ ok: true } & WriteReport) | Failure
export type CheckResult =
  ({ ok: true } & Pick<WriteReport, "conflicts" | "failed">) | Failure
export type SettleResult = { ok: true } | Failure
export type ReadResult = { ok: true; version: OutsideVersion } | Failure

export type OutsideVersion =
  | { kind: "file"; bytes: Bytes; hash: ContentHash }
  | { kind: "deleted" }
  /** Never followed: a link could bring any file of this computer in. */
  | { kind: "blocked" }
  | { kind: "too-large" }

interface Wanted {
  content: FileContent
  hash: ContentHash
  /** The project has the same path twice. Only the first counts. */
  twice: boolean
}

/** What to do with a path after looking at it. */
type Verdict =
  | { is: "conflict"; conflict: Conflict }
  | { is: "failed"; problem: DiskProblem }
  /** The file is as we left it, and `entry` is up to date. */
  | { is: "ours"; entry: Entry; mode: number }
  | { is: "absent" }

/** How many files are open at a time. */
const parallel = 8

const folderOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")))
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1)

/** From the innermost to the outermost. */
function foldersOf(path: string): string[] {
  const folders: string[] = []
  for (let at = folderOf(path); at; at = folderOf(at)) folders.push(at)
  return folders
}

/** An entry has these while nothing is being done to its file. */
const settled = { next: null, fresh: null, removing: false }

/**
 * An open folder. Calls wait for each other, so they can be made at any time.
 * Close it to let others write there.
 */
export class ProjectFolder {
  /** With all links resolved. */
  readonly path: string
  private readonly identity: { dev: bigint; ino: bigint }
  private readonly id: number
  private readonly records: Records
  private readonly names: OwnNames
  private readonly durable: boolean
  private readonly entries: Map<ProjectPath, Entry>
  /** Folders that we made, with their `idOf`. */
  private readonly made: Map<string, string>
  private readonly binaryHashes = new WeakMap<Bytes, ContentHash>()
  /** Null before the first `write`. */
  private project: Map<ProjectPath, Wanted> | null = null
  /** The part of `project` that can exist together, and what is left out. */
  private wanted: ReadonlyMap<ProjectPath, Wanted> | null = null
  private clashes: ProjectPath[] = []
  /** Files of the project whose content is not at hand. They stay. */
  private unavailable = new Set<ProjectPath>()
  /**
   * Had a conflict, failed, or was just settled. The next write looks at it
   * again, even if the project has not changed it.
   */
  private readonly doubtful = new Set<ProjectPath>()
  private last: Promise<unknown> = Promise.resolve()
  private closed = false

  /** Use `openProjectFolder`. */
  constructor(
    path: string,
    row: FolderRow,
    records: Records,
    identity: { dev: bigint; ino: bigint },
    durable: boolean
  ) {
    this.path = path
    this.id = row.id
    this.records = records
    this.identity = { dev: identity.dev, ino: identity.ino }
    this.names = new OwnNames(row.token)
    this.durable = durable
    this.entries = records.files(row.id)
    this.made = records.madeFolders(row.id)
  }

  /**
   * Makes the folder like the project. Only touches files whose content is
   * another one than last time, so this is cheap for every key press.
   *
   * `unavailable` are files that the project has but whose content is missing:
   * `problems` of `takeSnapshot`. Without it they would be deleted.
   *
   * Of files whose paths cannot exist together everywhere, such as `a` with
   * `A` or `a/b`, the first is written and the others are `skipped`.
   */
  write(
    files: readonly SnapshotFile[],
    { unavailable = [] }: { unavailable?: Iterable<ProjectPath> } = {}
  ): Promise<WriteResult> {
    return this.inTurn(
      (root) => this.bringUpToDate(root, this.wanted!),
      async () => {
        const project = new Map<ProjectPath, Wanted>()
        for (const { path, content } of files) {
          const first = project.get(path)
          if (first) first.twice = true
          else project.set(path, await this.want(path, content))
        }
        this.project = project
        this.unavailable = new Set(unavailable)
        this.leaveOutClashes()
      }
    )
  }

  /**
   * Like `write` with the files that these changes lead to. It needs a `write`
   * before. Also tries again what did not work until now.
   *
   * `unavailable` replaces the earlier one. Without it, that stays.
   */
  apply(
    changes: readonly FileChange[],
    { unavailable }: { unavailable?: Iterable<ProjectPath> } = {}
  ): Promise<WriteResult> {
    return this.inTurn(
      (root) => this.bringUpToDate(root, this.wanted!),
      async () => {
        if (!this.project) throw new Error("Call write() before apply()")
        for (const change of changes) {
          const { path } = change
          if (change.type === "delete") {
            this.project.delete(path)
            this.unavailable.delete(path)
          } else this.project.set(path, await this.want(path, change.content))
        }
        if (unavailable) this.unavailable = new Set(unavailable)
        this.leaveOutClashes()
      }
    )
  }

  /**
   * Looks at every file that we wrote. New files from others are not reported
   * unless the project has the same path.
   */
  check(): Promise<CheckResult> {
    return this.inTurn(async (root) => {
      const paths = new Set(this.entries.keys())
      for (const path of this.wanted?.keys() ?? []) {
        if (!whySkipped(path)) paths.add(path)
      }
      const verdicts = await this.examine(root, paths)
      const report: WriteReport = { conflicts: [], skipped: [], failed: [] }
      for (const [path, verdict] of verdicts) note(report, path, verdict)
      const { conflicts, failed } = report
      return {
        ok: true,
        conflicts: conflicts.sort(byPath),
        failed: failed.sort(byPath),
      }
    })
  }

  /** The version of a file that is in the folder, to take it over. */
  read(path: ProjectPath): Promise<ReadResult> {
    return this.inTurn(async (root) => {
      if (whySkipped(path)) return { ok: true, version: { kind: "blocked" } }
      let version: OutsideVersion
      try {
        // Held, so that no link can bring in a file from elsewhere.
        version = await inFolder(root, folderOf(path), (place) =>
          held(place, this.names, () => readVersion(place.at(nameOf(path))))
        )
      } catch (error) {
        if (error instanceof BlockedError) version = { kind: "blocked" }
        else if (codeOf(error) === "ENOENT") version = { kind: "deleted" }
        else throw error
      }
      return { ok: true, version }
    })
  }

  /**
   * Ends a conflict: the version that the person has seen may be replaced or
   * deleted from now on. If the file has changed again since, it is a conflict
   * again. `found` comes from the conflict or from `read`.
   *
   * Writes nothing. To replace the file, call `write` next. To take the outside
   * version over, first store it in the project, then call this, then `write`.
   */
  settle(path: ProjectPath, found: ContentHash | null): Promise<SettleResult> {
    return this.inTurn(async () => {
      // Nothing with such a name is ever ours.
      if (whySkipped(path)) return { ok: true }
      this.save([
        [
          path,
          found === null
            ? undefined
            : { ...settled, hash: found, stamp: null, written: true },
        ],
      ])
      this.doubtful.add(path)
      return { ok: true }
    })
  }

  /**
   * Leaves a file to the person for good, for one that the project has deleted.
   * It is only reported again if the project gets the same path again.
   */
  release(path: ProjectPath): Promise<SettleResult> {
    return this.settle(path, null)
  }

  /** Waits for running calls. The files stay. */
  close(): Promise<void> {
    const closing = this.last.then(() => {
      if (!this.closed) this.records.close()
      this.closed = true
    })
    this.last = closing
    return closing
  }

  /**
   * Internal: deletes temporary files that a crash left behind, and finds out
   * how far it came.
   */
  async cleanUp(): Promise<void> {
    const folders = new Set(["", ...this.made.keys()])
    const contents = new Set<ContentHash | null>()
    const interrupted: ProjectPath[] = []
    for (const [path, { hash, next, removing }] of this.entries) {
      folders.add(folderOf(path))
      contents.add(hash).add(next)
      if (next || removing) interrupted.push(path)
    }
    const root = await Place.root(this.path)
    try {
      for (const folder of folders) {
        await inFolder(root, folder, async (place) => {
          for (const name of await readdir(place.at("."))) {
            const kind = this.names.kindOf(name)
            if (!kind) continue
            const found = await look(place.at(name))
            // What was there before us can be someone's only copy.
            const known = found.kind === "file" && contents.has(found.hash)
            if (kind === "old" && !known) continue
            discard(place, name)
          }
        }).catch((error: unknown) => void diskProblem(error))
      }
      // Now, because later a person can have made or deleted the same file.
      await this.examine(root, interrupted)
    } finally {
      await root.close()
    }
  }

  /**
   * Runs one call after another, each with the folder itself held. `before`
   * also runs if the folder is not there, so that no change is forgotten.
   */
  private inTurn<T>(
    work: (root: Place) => Promise<T>,
    before?: () => Promise<void>
  ): Promise<T | Failure> {
    const turn = this.last.then(async (): Promise<T | Failure> => {
      if (this.closed) return { ok: false, problem: "closed" }
      await before?.()
      try {
        const root = await Place.root(this.path)
        try {
          const { dev, ino } = root.identity
          if (dev !== this.identity.dev || ino !== this.identity.ino) {
            return { ok: false, problem: "other-folder" }
          }
          return await work(root)
        } finally {
          await root.close()
        }
      } catch (error) {
        if (isRecordsError(error)) {
          return { ok: false, problem: recordsProblem(error) }
        }
        return { ok: false, problem: diskProblem(error) }
      }
    })
    this.last = turn.catch(() => {})
    return turn
  }

  private async want(path: ProjectPath, content: FileContent): Promise<Wanted> {
    const before = this.project?.get(path)
    if (content.kind === "text") {
      const old = before?.content
      // Unchanged text is the same string, so this compares no characters.
      const same = old?.kind === "text" && old.text === content.text
      const hash = same ? before!.hash : hashOf(Buffer.from(content.text))
      return { content, hash, twice: false }
    }
    // Not `content.hash`, which is only what someone says about the bytes.
    let hash = this.binaryHashes.get(content.bytes)
    if (!hash) {
      hash = await hashContent(content.bytes)
      this.binaryHashes.set(content.bytes, hash)
    }
    return { content, hash, twice: false }
  }

  private leaveOutClashes(): void {
    const wanted = new Map<ProjectPath, Wanted>()
    this.clashes = []
    const files = new Set<string>()
    const folders = new Set<string>()
    for (const [path, file] of this.project!) {
      const key = pathClashKey(path)
      const around = foldersOf(key)
      if (
        files.has(key) ||
        folders.has(key) ||
        around.some((folder) => files.has(folder))
      ) {
        this.clashes.push(path)
        continue
      }
      files.add(key)
      for (const folder of around) folders.add(folder)
      wanted.set(path, file)
      if (file.twice) this.clashes.push(path)
    }
    this.wanted = wanted
  }

  private async bringUpToDate(
    root: Place,
    wanted: ReadonlyMap<ProjectPath, Wanted>
  ): Promise<{ ok: true } & WriteReport> {
    const skipped: WriteReport["skipped"] = this.clashes.map((path) => ({
      path,
      reason: whySkipped(path) ?? "clash",
    }))
    const changed: ProjectPath[] = []
    for (const [path, { hash }] of wanted) {
      const entry = this.entries.get(path)
      const known = entry?.hash === hash && !entry.next && !entry.removing
      if (known && !this.doubtful.has(path)) continue
      const reason = whySkipped(path)
      if (reason) skipped.push({ path, reason })
      else changed.push(path)
    }
    const gone = Array.from(this.entries.keys()).filter(
      (path) => !wanted.has(path) && !this.unavailable.has(path)
    )
    const report: WriteReport = { conflicts: [], skipped, failed: [] }
    // Deletions first: a file can take the place of a folder, and the reverse.
    if (gone.length > 0) {
      await this.deleteFiles(root, gone, report)
      await this.deleteEmptyFolders(root, wanted)
    }
    if (changed.length > 0) {
      await this.writeFiles(root, changed, wanted, report)
    }
    for (const { path } of report.failed) this.doubtful.add(path)
    for (const list of Object.values(report)) list.sort(byPath)
    return { ok: true, ...report }
  }

  private async deleteFiles(
    root: Place,
    paths: ProjectPath[],
    report: WriteReport
  ): Promise<void> {
    const verdicts = await this.examine(root, paths)
    const done: ProjectPath[] = []
    const unsure: ProjectPath[] = []
    for (const [path, verdict] of verdicts) {
      if (verdict.is === "ours") done.push(path)
      else note(report, path, verdict)
    }
    const before = new Map(done.map((path) => [path, this.entries.get(path)!]))
    this.save(
      Array.from(before, ([path, entry]) => [
        path,
        { ...entry, removing: true },
      ])
    )
    // What fails is as it was before.
    const results = new Map<ProjectPath, Entry | undefined>(before)
    await eachFile(root, done, {
      changing: this.names,
      work: async (place, path) => {
        const hashes = new Set([before.get(path)!.hash!])
        const ok = await remove(place, nameOf(path), this.names, hashes)
        if (ok) results.set(path, undefined)
        else unsure.push(path)
      },
      failed: (path, problem) => {
        if (problem === "missing") unsure.push(path)
        else report.failed.push({ path, problem })
      },
    })
    this.save(results, { durable: false })
    await this.lookAgain(root, unsure, report)
  }

  private async writeFiles(
    root: Place,
    paths: ProjectPath[],
    wanted: ReadonlyMap<ProjectPath, Wanted>,
    report: WriteReport
  ): Promise<void> {
    const verdicts = await this.examine(root, paths)
    const modes = new Map<ProjectPath, number>()
    const before = new Map<ProjectPath, Entry | undefined>()
    const intents = new Map<ProjectPath, Entry>()
    for (const [path, verdict] of verdicts) {
      if (verdict.is === "conflict" || verdict.is === "failed") {
        note(report, path, verdict)
        continue
      }
      const { hash } = wanted.get(path)!
      const entry = verdict.is === "ours" ? verdict.entry : undefined
      if (entry?.hash === hash) continue
      if (verdict.is === "ours") modes.set(path, verdict.mode)
      before.set(path, entry)
      intents.set(path, {
        ...settled,
        hash: entry?.hash ?? null,
        next: hash,
        stamp: null,
        written: entry?.written ?? true,
      })
    }
    // Before the first file, so that we know our own files after a crash.
    this.save(intents)

    // What fails is as it was before.
    const results = new Map(before)
    const unsure: ProjectPath[] = []
    let full = false
    const failed = (path: ProjectPath, problem: DiskProblem) => {
      if (problem === "full") full = true
      report.failed.push({ path, problem })
    }
    await eachFile(root, intents.keys(), {
      changing: this.names,
      work: async (place, path) => {
        // Each further file would only fail more slowly.
        if (full) return failed(path, "full")
        const { content, hash } = wanted.get(path)!
        const old = before.get(path)
        const bytes =
          content.kind === "text" ? Buffer.from(content.text) : content.bytes
        const ok = await put(place, nameOf(path), bytes, {
          names: this.names,
          expected: old?.hash ? new Set([old.hash]) : null,
          mode: modes.get(path),
          durable: this.durable,
          ready: old
            ? undefined
            : (fresh) => {
                const intent = { ...intents.get(path)!, fresh }
                this.save([[path, intent]], { durable: false })
              },
        })
        if (ok) {
          const written = old?.written ?? true
          results.set(path, { ...settled, hash, stamp: null, written })
        } else unsure.push(path)
      },
      failed,
      making: {
        names: this.names,
        made: (folder, id) => {
          this.made.set(folder, id)
          this.records.transaction(
            () => this.records.addMade(this.id, folder, id),
            { durable: false }
          )
        },
      },
    })
    this.save(results, { durable: false })
    await this.lookAgain(root, unsure, report)
  }

  /** For files that changed between the first look and the last moment. */
  private async lookAgain(
    root: Place,
    paths: ProjectPath[],
    report: WriteReport
  ): Promise<void> {
    if (paths.length === 0) return
    for (const [path, verdict] of await this.examine(root, paths)) {
      if (verdict.is === "conflict" || verdict.is === "failed") {
        note(report, path, verdict)
      } else if (verdict.is === "ours" || this.wanted?.has(path)) {
        // Someone changed it and changed it back.
        report.failed.push({ path, problem: "swapped" })
      }
    }
  }

  /**
   * Looks at files and decides whose they are. Remembers what it learns, such
   * as that a file has become equal to the project's.
   */
  private async examine(
    root: Place,
    paths: Iterable<ProjectPath>
  ): Promise<Map<ProjectPath, Verdict>> {
    const verdicts = new Map<ProjectPath, Verdict>()
    const updates = new Map<ProjectPath, Entry | undefined>()
    const judge = (path: ProjectPath, found: Found) => {
      const old = this.entries.get(path)
      const { verdict, entry } = this.judge(path, found, old)
      verdicts.set(path, verdict)
      if (verdict.is === "conflict") this.doubtful.add(path)
      else this.doubtful.delete(path)
      if (!isDeepStrictEqual(entry, old)) updates.set(path, entry)
    }
    await eachFile(root, paths, {
      work: async (place, path) =>
        judge(path, await look(place.at(nameOf(path)), this.entries.get(path))),
      failed: (path, problem, error) => {
        if (problem === "missing") judge(path, { kind: "absent" })
        else if (error instanceof BlockedError) judge(path, { kind: "blocked" })
        else {
          verdicts.set(path, { is: "failed", problem })
          this.doubtful.add(path)
        }
      },
    })
    this.save(updates, { durable: false })
    return verdicts
  }

  private judge(
    path: ProjectPath,
    found: Found,
    old: Entry | undefined
  ): { verdict: Verdict; entry: Entry | undefined } {
    const wanted = this.wanted?.get(path)
    const deleting =
      this.wanted !== null && !wanted && !this.unavailable.has(path)
    // We have looked, so it no longer matters what we were about to do.
    const known = old?.hash ? { ...old, ...settled } : undefined
    const conflict = (kind: Conflict["kind"], entry: Entry | undefined) => ({
      verdict: {
        is: "conflict" as const,
        conflict: {
          path,
          kind,
          found: found.kind === "file" ? found.hash : null,
          deleting,
        },
      },
      entry,
    })

    if (found.kind === "blocked") return conflict("blocked", old)
    if (found.kind === "absent") {
      if (known && !old?.removing && !deleting) {
        return conflict("deleted", known)
      }
      return { verdict: { is: "absent" }, entry: undefined }
    }
    const { hash, stamp, id, mode } = found
    const ours = old && (hash === old.hash || hash === old.next)
    if (ours || hash === wanted?.hash) {
      // Not ours if it was there before us, even with the same content.
      const written = known ? known.written : old?.fresh === id
      const entry: Entry = { ...settled, hash, stamp, written }
      if (deleting && !written) return conflict("foreign", entry)
      return { verdict: { is: "ours", entry, mode }, entry }
    }
    return conflict(known ? "changed" : "foreign", known)
  }

  private save(
    files: Iterable<readonly [ProjectPath, Entry | undefined]>,
    { durable = true } = {}
  ): void {
    const list = Array.from(files)
    if (list.length === 0) return
    this.records.transaction(() => this.records.saveFiles(this.id, list), {
      durable: durable && this.durable,
    })
    for (const [path, entry] of list) {
      if (entry) this.entries.set(path, entry)
      else this.entries.delete(path)
    }
  }

  /** Only folders that we made, and that are empty. */
  private async deleteEmptyFolders(
    root: Place,
    wanted: ReadonlyMap<ProjectPath, Wanted>
  ): Promise<void> {
    if (this.made.size === 0) return
    const needed = new Set<string>()
    for (const path of wanted.keys()) {
      for (const folder of foldersOf(path)) needed.add(folder)
    }
    const gone: string[] = []
    // Inner folders first.
    const folders = Array.from(this.made).sort(
      ([a], [b]) => b.length - a.length
    )
    for (const [folder, id] of folders) {
      if (needed.has(folder)) continue
      try {
        await inFolder(root, folderOf(folder), (place) =>
          held(place, this.names, () => removeEmpty(place, nameOf(folder), id))
        )
      } catch (error) {
        // Someone's files are in it, or it is a link now.
        if (diskProblem(error) !== "missing") continue
      }
      gone.push(folder)
    }
    if (gone.length === 0) return
    this.records.transaction(
      () => gone.forEach((folder) => this.records.removeMade(this.id, folder)),
      { durable: false }
    )
    for (const folder of gone) this.made.delete(folder)
  }
}

const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : 1

function note(report: WriteReport, path: ProjectPath, verdict: Verdict): void {
  if (verdict.is === "conflict") report.conflicts.push(verdict.conflict)
  if (verdict.is === "failed") {
    report.failed.push({ path, problem: verdict.problem })
  }
}

async function readVersion(path: string): Promise<OutsideVersion> {
  const stats = await lstat(path, { bigint: true })
  if (!stats.isFile()) return { kind: "blocked" }
  if (stats.size > IMPORT_LIMITS.fileBytes) return { kind: "too-large" }
  const chunks: Buffer[] = []
  // The buffer is used again for the next part.
  const read = await readFile(path, stats, (part) => {
    chunks.push(Buffer.from(part))
  })
  if (!read) return { kind: "blocked" }
  const bytes = new Uint8Array(Buffer.concat(chunks))
  return { kind: "file", bytes, hash: hashOf(bytes) }
}

interface Making {
  names: OwnNames
  /** Hears of each folder that was made, with its `idOf`. */
  made: (folder: string, id: string) => void
}

/** With `making`, it makes the folders that are missing on the way. */
async function inFolder<T>(
  root: Place,
  folder: string,
  work: (place: Place) => Promise<T>,
  making?: Making
): Promise<T> {
  let place = root
  let path = ""
  try {
    for (const name of folder === "" ? [] : folder.split("/")) {
      path = path === "" ? name : `${path}/${name}`
      let inner: Place
      try {
        inner = await place.enter(name)
      } catch (error) {
        if (!making || codeOf(error) !== "ENOENT") throw error
        const outer = place
        const id = await held(outer, making.names, () => outer.make(name))
        if (id !== null) making.made(path, id)
        inner = await place.enter(name)
      }
      if (place !== root) await place.close()
      place = inner
    }
    return await work(place)
  } finally {
    if (place !== root) await place.close()
  }
}

/** For everything that changes files: the folder stays where it is meanwhile. */
async function held<T>(
  place: Place,
  names: OwnNames,
  work: () => Promise<T>
): Promise<T> {
  const letGo = await place.hold(names.next("new"))
  try {
    return await work()
  } finally {
    await letGo()
  }
}

/**
 * Enters each folder once, and works on a few of its files at a time. `changing`
 * is for everything but looking.
 */
export async function eachFile(
  root: Place,
  paths: Iterable<ProjectPath>,
  {
    work,
    failed,
    changing,
    making,
  }: {
    work: (place: Place, path: ProjectPath) => Promise<void> | void
    failed: (path: ProjectPath, problem: DiskProblem, error: unknown) => void
    changing?: OwnNames
    making?: Making
  }
): Promise<void> {
  const folders = new Map<string, ProjectPath[]>()
  for (const path of paths) {
    const files = folders.get(folderOf(path))
    if (files) files.push(path)
    else folders.set(folderOf(path), [path])
  }
  for (const [folder, files] of folders) {
    const waiting = new Set(files)
    const next = async (place: Place) => {
      for (const path of waiting) {
        waiting.delete(path)
        try {
          await work(place, path)
        } catch (error) {
          failed(path, diskProblem(error), error)
        }
      }
    }
    try {
      await inFolder(
        root,
        folder,
        async (place) => {
          const all = () =>
            Promise.all(Array.from({ length: parallel }, () => next(place)))
          await (changing ? held(place, changing, all) : all())
        },
        making
      )
    } catch (error) {
      if (isRecordsError(error)) throw error
      for (const path of waiting) failed(path, diskProblem(error), error)
    }
  }
}
