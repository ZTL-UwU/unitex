import { randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import path from "node:path"
// `Database` is the newer name, which the Node inside Electron 45 lacks.
import { DatabaseSync } from "node:sqlite"

import type { ContentHash, ProjectPath } from "@unitex/project-model"

import { isRecordsError } from "./problems.ts"

/** What we know about a file that we wrote, or found equal to the project's. */
export interface Entry {
  /** Null while the file is written for the first time. */
  hash: ContentHash | null
  /** Set before writing. After a crash, the file has this or `hash`. */
  next: ContentHash | null
  /**
   * The `id` of the file that we are about to put there for the first time.
   * After a crash, another one with the same content is not ours.
   */
  fresh: string | null
  /** Set before deleting. After a crash, the file can be gone. */
  removing: boolean
  /** Tells without reading that the file still has `hash`. See `look`. */
  stamp: string | null
  /** False if the file was there before us. Then we do not delete it. */
  written: boolean
}

export interface FolderRow {
  id: number
  project: string
  path: string
  /** Empty until the folder was opened once. */
  ino: string
  token: string
}

const schema = `
  CREATE TABLE IF NOT EXISTS folder (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL UNIQUE,
    path TEXT NOT NULL UNIQUE,
    ino TEXT NOT NULL,
    token TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS file (
    folder INTEGER NOT NULL REFERENCES folder ON DELETE CASCADE,
    path TEXT NOT NULL,
    hash TEXT,
    next TEXT,
    fresh TEXT,
    removing INTEGER NOT NULL,
    stamp TEXT,
    written INTEGER NOT NULL,
    PRIMARY KEY (folder, path)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS made (
    folder INTEGER NOT NULL REFERENCES folder ON DELETE CASCADE,
    path TEXT NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY (folder, path)
  ) STRICT, WITHOUT ROWID;
`

/**
 * What was written into which folder. It is in the app's own data and not in
 * the folder: a folder can come from someone else, and a forged record in it
 * would make us overwrite files. A copied folder also has to start without one.
 *
 * SQLite survives crashes, and its locks end with the process that holds them.
 */
export class Records {
  private readonly db: DatabaseSync
  private readonly folder: string | null
  private lock: DatabaseSync | null = null

  /** Without a folder, everything is forgotten at the end. */
  constructor(folder: string | null) {
    this.folder = folder
    if (folder !== null) mkdirSync(folder, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(
      folder === null ? ":memory:" : path.join(folder, "folders.db"),
      { timeout: 5000 }
    )
    try {
      this.db.exec("PRAGMA journal_mode = WAL")
      this.transaction(() => this.db.exec(schema))
    } catch (error) {
      // Windows would not let anyone delete a damaged file that is still open.
      this.db.close()
      throw error
    }
  }

  folders(): FolderRow[] {
    return this.db
      .prepare("SELECT * FROM folder")
      .all() as unknown as FolderRow[]
  }

  addFolder(project: string, path: string): FolderRow {
    return this.db
      .prepare(
        `INSERT INTO folder (project, path, ino, token) VALUES (?, ?, '', ?)
         RETURNING *`
      )
      .get(project, path, newToken()) as unknown as FolderRow
  }

  moveFolder(id: number, path: string, ino: string): void {
    this.db
      .prepare("UPDATE folder SET path = ?, ino = ? WHERE id = ?")
      .run(path, ino, id)
  }

  oneFolder(id: number): FolderRow {
    return this.db
      .prepare("SELECT * FROM folder WHERE id = ?")
      .get(id) as unknown as FolderRow
  }

  /** Forgets which files are ours. */
  clearFolder(id: number): void {
    this.db.prepare("DELETE FROM file WHERE folder = ?").run(id)
    this.db.prepare("DELETE FROM made WHERE folder = ?").run(id)
    this.db
      .prepare("UPDATE folder SET token = ? WHERE id = ?")
      .run(newToken(), id)
  }

  removeFolder(id: number): void {
    this.db.prepare("DELETE FROM folder WHERE id = ?").run(id)
  }

  files(id: number): Map<ProjectPath, Entry> {
    const rows = this.db
      .prepare(
        `SELECT path, hash, next, fresh, removing, stamp, written
         FROM file WHERE folder = ?`
      )
      .all(id) as unknown as (Omit<Entry, "removing" | "written"> & {
      path: ProjectPath
      removing: number
      written: number
    })[]
    return new Map(
      rows.map(({ path, removing, written, ...rest }) => [
        path,
        { ...rest, removing: removing === 1, written: written === 1 },
      ])
    )
  }

  saveFiles(
    id: number,
    files: Iterable<readonly [ProjectPath, Entry | undefined]>
  ): void {
    const save = this.db.prepare(
      `INSERT OR REPLACE INTO file
         (folder, path, hash, next, fresh, removing, stamp, written)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const remove = this.db.prepare(
      "DELETE FROM file WHERE folder = ? AND path = ?"
    )
    for (const [path, entry] of files) {
      if (entry) {
        const { hash, next, fresh, stamp } = entry
        const removing = entry.removing ? 1 : 0
        const written = entry.written ? 1 : 0
        save.run(id, path, hash, next, fresh, removing, stamp, written)
      } else remove.run(id, path)
    }
  }

  /** Folders that we made, and may delete once they are empty. With `idOf`. */
  madeFolders(id: number): Map<string, string> {
    const rows = this.db
      .prepare("SELECT path, id FROM made WHERE folder = ?")
      .all(id) as unknown as { path: string; id: string }[]
    return new Map(rows.map(({ path, id }) => [path, id]))
  }

  addMade(id: number, path: string, made: string): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO made (folder, path, id) VALUES (?, ?, ?)"
      )
      .run(id, path, made)
  }

  removeMade(id: number, path: string): void {
    this.db
      .prepare("DELETE FROM made WHERE folder = ? AND path = ?")
      .run(id, path)
  }

  /**
   * `durable` waits until the disk has it. Without that, a power cut can undo
   * the last ones, but not damage the records.
   */
  transaction<T>(work: () => T, { durable = true } = {}): T {
    this.db.exec(`PRAGMA synchronous = ${durable ? "FULL" : "NORMAL"}`)
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = work()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      // A full disk can have ended the transaction already.
      if (this.db.isTransaction) this.db.exec("ROLLBACK")
      throw error
    }
  }

  /** False if someone else has it, here or in another process. */
  lockFolder(id: number): boolean {
    if (this.folder === null) return true
    const lock = new DatabaseSync(path.join(this.folder, `folder-${id}.lock`))
    try {
      lock.exec("BEGIN EXCLUSIVE")
    } catch (error) {
      lock.close()
      if (isBusy(error)) return false
      throw error
    }
    this.lock = lock
    return true
  }

  close(): void {
    this.lock?.close()
    this.lock = null
    this.db.close()
  }
}

/** SQLITE_BUSY, whose reason is in the higher bits. */
const isBusy = (error: unknown) =>
  isRecordsError(error) && ((error as { errcode: number }).errcode & 0xff) === 5

const newToken = () => randomBytes(8).toString("hex")
