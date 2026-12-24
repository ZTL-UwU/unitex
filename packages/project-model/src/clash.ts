import type { FileId } from "./ids.ts"
import { pathClashKey, projectPath, type ProjectPath } from "./path.ts"
import { utf8Length } from "./utf8.ts"

/** Internal: `project.ts` and `import.ts` are the ways to use this. */

export interface PlacedFile {
  /** Where the file is shown, compiled and exported. */
  path: ProjectPath
  /** The file that keeps the stored path, if this one had to give way. */
  gaveWayTo: FileId | null
}

/** The clash keys of the folders a file is in: `a` and `a/b` for `a/b/c`. */
function folderKeys(key: string): string[] {
  const keys: string[] = []
  for (let at = key.indexOf("/"); at >= 0; at = key.indexOf("/", at + 1)) {
    keys.push(key.slice(0, at))
  }
  return keys
}

/**
 * The clash rule. Two people can give two files the same path at the same
 * moment, or make a file `a` and a file `a/b`. Yjs keeps both files, and every
 * machine then works out the same places for them from the document alone:
 *
 * 1. A file whose path is also a folder gives way, because moving one file
 *    disturbs less than moving a folder.
 * 2. Of files with the same path, the one with the lowest ID keeps it.
 * 3. A file that gives way is shown next to it with the start of its ID in its
 *    name: `refs (1f0c22ab).bib`. The name depends only on the file's own ID,
 *    so it stays the same when more files clash.
 *
 * The document is not changed. Two clients repairing it could undo each other's
 * repair, and offline clients would repair what is already settled. The stored
 * path comes back by itself once the other file moves away, and renaming either
 * file ends the clash for good.
 */
export function settlePaths(
  stored: ReadonlyMap<FileId, ProjectPath>
): Map<FileId, PlacedFile> {
  const files = Array.from(stored, ([id, path]) => ({
    id,
    path,
    key: pathClashKey(path),
  })).sort((a, b) => (a.id < b.id ? -1 : 1))

  /** By clash key, the first file in a folder and the file that has a path. */
  const folders = new Map<string, FileId>()
  const taken = new Map<string, FileId>()
  for (const { id, key } of files) {
    for (const folder of folderKeys(key)) {
      if (!folders.has(folder)) folders.set(folder, id)
    }
  }

  const placed = new Map<FileId, PlacedFile>()
  const givingWay: { id: FileId; path: ProjectPath; to: FileId }[] = []
  for (const { id, path, key } of files) {
    const to = folders.get(key) ?? taken.get(key)
    if (to !== undefined) {
      givingWay.push({ id, path, to })
      continue
    }
    taken.set(key, id)
    placed.set(id, { path, gaveWayTo: null })
  }

  // Last, so that no invented name takes the place of a real one. The names
  // add no folder: the file it gave way to is in the same one.
  for (const { id, path, to } of givingWay) {
    for (const suffix of suffixes(id)) {
      const aside = addSuffix(path, suffix)
      const key = pathClashKey(aside)
      if (folders.has(key) || taken.has(key)) continue
      taken.set(key, id)
      placed.set(id, { path: aside, gaveWayTo: to })
      break
    }
  }
  return placed
}

/** Never ends, because someone can have used any of these names on purpose. */
function* suffixes(id: FileId): Generator<string> {
  yield id.slice(0, 8)
  yield id
  for (let count = 2; ; count++) yield `${id}-${count}`
}

/** `a/refs.bib` -> `a/refs (suffix).bib`, shortened to fit the limits. */
function addSuffix(path: ProjectPath, suffix: string): ProjectPath {
  const slash = path.lastIndexOf("/") + 1
  const folder = path.slice(0, slash)
  const name = path.slice(slash)
  const dot = name.lastIndexOf(".")
  // More than this after the last dot is not a file type but part of the name.
  const type = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ""
  const end = ` (${suffix})${type}`

  let room = Math.min(255, 512 - utf8Length(folder)) - utf8Length(end)
  let start = ""
  for (const character of name.slice(0, name.length - type.length)) {
    room -= utf8Length(character)
    if (room < 0) break
    start += character
  }
  // In a folder whose own path nearly fills the limit, no name is short enough.
  return projectPath(start === "" ? `file${end}` : folder + start + end)
}

/** Finds clashes in a list that grows one path at a time. */
export class PathIndex {
  private readonly files = new Map<string, ProjectPath>()
  private readonly folders = new Map<string, ProjectPath>()

  /** A path already added that cannot exist together with this one. */
  findClash(path: ProjectPath): ProjectPath | null {
    const key = pathClashKey(path)
    const same = this.files.get(key) ?? this.folders.get(key)
    if (same !== undefined) return same
    for (const folder of folderKeys(key)) {
      const file = this.files.get(folder)
      if (file !== undefined) return file
    }
    return null
  }

  add(path: ProjectPath): void {
    const key = pathClashKey(path)
    this.files.set(key, path)
    for (const folder of folderKeys(key)) this.folders.set(folder, path)
  }
}
