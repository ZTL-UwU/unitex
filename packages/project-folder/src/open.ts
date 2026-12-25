import { constants, type Dirent } from "node:fs"
import { access, lstat, mkdir, readdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"

import { pathClashKey, type ProjectPath } from "@unitex/project-model"

import { look } from "./files.ts"
import { Place } from "./place.ts"
import {
  codeOf,
  diskProblem,
  isRecordsError,
  type DiskProblem,
} from "./problems.ts"
import { eachFile, nameOf, ProjectFolder } from "./project-folder.ts"
import { Records } from "./records.ts"

export interface OpenOptions {
  /** Absolute. Links on the way to it are followed once, here. */
  folder: string
  /** The project's ID, which is only compared. */
  project: string
  /**
   * Where to remember what was written: a folder in the app's own data, the
   * same for all projects. Null for a folder that only this process uses and
   * throws away: nothing is remembered or locked, and nothing waits for the
   * disk.
   */
  records: string | null
  /** Make the folder if it is missing. The one around it has to exist. */
  create?: boolean
  /**
   * After `other-folder`, or to start again: forget what was written. Every
   * file that differs from the project's is then someone else's.
   */
  startOver?: boolean
}

export type FolderProblem =
  | DiskProblem
  /**
   * The home folder, one around it, or the app's own data. A project could put
   * files there that the system runs.
   */
  | "unsuitable"
  /** It is, contains or is inside the folder of another project. */
  | "taken"
  /** It is open already, here or in another process. */
  | "busy"
  /**
   * Another folder is at this place now, such as the empty one that stays when
   * a disk is removed. Nothing in it is ours. Or there is none any more, and
   * `create` would start with an empty one.
   */
  | "other-folder"
  /** The app's own data cannot be read or written. */
  | "records"

export type OpenResult =
  | {
      ok: true
      folder: ProjectFolder
      /** The project was written here before. */
      known: boolean
      /** Files are here that we have not written. */
      occupied: boolean
    }
  | { ok: false; problem: Exclude<FolderProblem, "taken"> }
  | { ok: false; problem: "taken"; project: string }

/** Whether the first folder is the second or around it. */
function contains(outer: string, inner: string): boolean {
  const way = path.relative(outer, inner)
  return (
    way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way)
  )
}

/** Prepares a folder for writing. Writes no file. */
export async function openProjectFolder(
  options: OpenOptions
): Promise<OpenResult> {
  let records: Records | undefined
  let opened = false
  try {
    // Everything is checked before the folder is made.
    const { folder, missing } = await locate(options)
    const home = await realpath(homedir()).catch(() => homedir())
    if (contains(folder, home)) return { ok: false, problem: "unsuitable" }
    if (!missing) {
      const stats = await lstat(folder)
      if (!stats.isDirectory()) return { ok: false, problem: "not-a-folder" }
      await access(folder, constants.W_OK | constants.X_OK)
    }

    records = openRecords(options.records)
    if (!records) return { ok: false, problem: "records" }
    if (options.records !== null) {
      const own = await realpath(options.records)
      if (contains(folder, own) || contains(own, folder)) {
        return { ok: false, problem: "unsuitable" }
      }
    }

    const claim = claimFolder(records, options.project, folder)
    if (!("id" in claim)) return claim
    const { id, isNew } = claim
    // Only the owner of the lock may change the rest.
    if (!records.lockFolder(id)) return { ok: false, problem: "busy" }
    const files = records.files(id)
    const keep =
      !options.startOver && (await isOurs(records, id, folder, missing))
    if (!keep && !options.startOver && files.size > 0) {
      const { path } = records.oneFolder(id)
      if (path === folder) return { ok: false, problem: "other-folder" }
    }

    if (missing) {
      try {
        await mkdir(folder)
      } catch (error) {
        if (codeOf(error) !== "EEXIST") {
          if (isNew) records.removeFolder(id)
          throw error
        }
      }
    }
    const stats = await lstat(folder, { bigint: true })
    if (!stats.isDirectory()) return { ok: false, problem: "not-a-folder" }
    records.transaction(() => {
      if (!keep) records!.clearFolder(id)
      records!.moveFolder(id, folder, String(stats.ino))
    })
    const known = keep && files.size > 0

    const result = new ProjectFolder(
      folder,
      records.oneFolder(id),
      records,
      stats,
      options.records !== null
    )
    await result.cleanUp()
    const occupied = await hasOthers(folder, records.files(id).keys())
    opened = true
    return { ok: true, folder: result, known, occupied }
  } catch (error) {
    if (isRecordsError(error)) return { ok: false, problem: "records" }
    return { ok: false, problem: diskProblem(error) }
  } finally {
    if (!opened) records?.close()
  }
}

/** The folder without links, or where it is going to be. */
async function locate({
  folder,
  create,
}: OpenOptions): Promise<{ folder: string; missing: boolean }> {
  try {
    return { folder: await realpath(folder), missing: false }
  } catch (error) {
    if (!create || codeOf(error) !== "ENOENT") throw error
  }
  const { dir, base } = path.parse(path.resolve(folder))
  return { folder: path.join(await realpath(dir), base), missing: true }
}

function openRecords(folder: string | null): Records | undefined {
  try {
    return new Records(folder)
  } catch (error) {
    if (!isRecordsError(error)) diskProblem(error)
    return undefined
  }
}

/** Finds or adds the project's row, unless the folder is another project's. */
function claimFolder(
  records: Records,
  project: string,
  folder: string
):
  | { id: number; isNew: boolean }
  | { ok: false; problem: "taken"; project: string } {
  return records.transaction(() => {
    const rows = records.folders()
    const other = rows.find(
      (row) =>
        row.project !== project &&
        (contains(row.path, folder) || contains(folder, row.path))
    )
    if (other) return { ok: false, problem: "taken", project: other.project }
    const row = rows.find((row) => row.project === project)
    if (row) return { id: row.id, isNew: false }
    return { id: records.addFolder(project, folder).id, isNew: true }
  })
}

/** Whether it is the folder that the records are about, here or moved. */
async function isOurs(
  records: Records,
  id: number,
  folder: string,
  missing: boolean
): Promise<boolean> {
  if (missing) return false
  const row = records.oneFolder(id)
  const samePath = row.path === folder
  const { ino } = await lstat(folder, { bigint: true })
  const sameInode = row.ino === String(ino)
  if (samePath && sameInode) return true
  // Inode numbers alone are not enough: some disks give new ones each time,
  // and the first folder of every disk has the same.
  return (samePath || sameInode) && hasOurFile(folder, records.files(id))
}

async function hasOurFile(
  folder: string,
  files: ReturnType<Records["files"]>
): Promise<boolean> {
  let found = false
  const root = await Place.root(folder)
  try {
    await eachFile(root, files.keys(), {
      work: async (place, path) => {
        if (found) return
        const file = await look(place.at(nameOf(path)))
        const { hash, next } = files.get(path)!
        if (file.kind !== "file") return
        if (file.hash === hash || file.hash === next) found = true
      },
      failed: () => {},
    })
  } finally {
    await root.close()
  }
  return found
}

/** Written by the system wherever someone looks into a folder. */
const systemFiles = new Set([".ds_store", "desktop.ini", "thumbs.db"])

async function hasOthers(
  folder: string,
  ours: Iterable<ProjectPath>
): Promise<boolean> {
  const known = new Set(Array.from(ours, pathClashKey))
  const waiting = [""]
  for (const inner of waiting) {
    let entries: Dirent[]
    try {
      const at = path.join(folder, inner)
      entries = await readdir(at, { withFileTypes: true })
    } catch {
      // Whatever we may not see is not ours.
      return true
    }
    for (const entry of entries) {
      const name = inner === "" ? entry.name : `${inner}/${entry.name}`
      if (entry.isDirectory()) waiting.push(name)
      else if (
        !known.has(pathClashKey(name as ProjectPath)) &&
        !systemFiles.has(entry.name.toLowerCase())
      ) {
        return true
      }
    }
  }
  return false
}

export type ForgetResult =
  { ok: true } | { ok: false; problem: "busy" | "records" }

/**
 * Forgets a project's folder, so that another project can use it. The files
 * stay. Also for a person who opened a folder and then changed their mind.
 */
export function forgetProjectFolder(options: {
  project: string
  records: string
}): ForgetResult {
  const records = openRecords(options.records)
  if (!records) return { ok: false, problem: "records" }
  try {
    const row = records
      .folders()
      .find(({ project }) => project === options.project)
    if (!row) return { ok: true }
    if (!records.lockFolder(row.id)) return { ok: false, problem: "busy" }
    records.transaction(() => records.removeFolder(row.id))
    return { ok: true }
  } catch (error) {
    if (!isRecordsError(error)) throw error
    return { ok: false, problem: "records" }
  } finally {
    records.close()
  }
}
