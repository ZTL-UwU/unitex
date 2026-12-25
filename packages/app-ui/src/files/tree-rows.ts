export interface ProjectFile {
  /** Stays the same when the file is renamed or moved. */
  id: string
  /** The full path in the project, such as `chapters/intro.tex`. */
  path: string
}

interface Row {
  name: string
  path: string
  /** From 0. */
  depth: number
  /** Position among its siblings, from 1. */
  position: number
  siblings: number
}
export type FolderRow = Row & { kind: "folder"; expanded: boolean }
export type FileRow = Row & { kind: "file"; id: string }
export type TreeRow = FolderRow | FileRow
/** Where a new file gets its name. */
export type NewRow = Row & { kind: "new" }

interface Folder {
  folders: Map<string, Folder>
  files: { name: string; file: ProjectFile }[]
}
const emptyFolder = (): Folder => ({ folders: new Map(), files: [] })

const { compare } = new Intl.Collator("en", { numeric: true })

/**
 * The rows a tree shows, top to bottom: folders first, then files, by name.
 * Folders exist only as parts of paths, as in the project document.
 *
 * `newIn` is the folder that gets a new file, or "" for the root. Its row is
 * above the other files there, and always in view: closed folders open for it,
 * and one that someone else deletes meanwhile stays.
 */
export function treeRows(
  files: readonly ProjectFile[],
  expandedFolders: ReadonlySet<string>
): TreeRow[]
export function treeRows(
  files: readonly ProjectFile[],
  expandedFolders: ReadonlySet<string>,
  newIn: string | null
): (TreeRow | NewRow)[]
export function treeRows(
  files: readonly ProjectFile[],
  expandedFolders: ReadonlySet<string>,
  newIn: string | null = null
): (TreeRow | NewRow)[] {
  const root = emptyFolder()
  const folderAt = (names: readonly string[]) => {
    let folder = root
    for (const part of names) {
      let child = folder.folders.get(part)
      if (!child) folder.folders.set(part, (child = emptyFolder()))
      folder = child
    }
    return folder
  }
  for (const file of files) {
    const names = file.path.split("/")
    const name = names.pop()!
    folderAt(names).files.push({ name, file })
  }
  const newFolder =
    newIn === null ? null : folderAt(newIn ? newIn.split("/") : [])
  const opened = new Set(newIn ? foldersOf(`${newIn}/`) : [])

  const rows: (TreeRow | NewRow)[] = []
  const add = (folder: Folder, parent: string, depth: number) => {
    const isNew = folder === newFolder
    const siblings = folder.folders.size + folder.files.length + (isNew ? 1 : 0)
    let position = 0
    const folders = [...folder.folders].sort(([a], [b]) => compare(a, b))
    for (const [name, child] of folders) {
      const path = parent + name
      const expanded = expandedFolders.has(path) || opened.has(path)
      const row = { name, path, depth, position: ++position, siblings }
      rows.push({ kind: "folder", expanded, ...row })
      if (expanded) add(child, `${path}/`, depth + 1)
    }
    if (isNew) {
      const row = { name: "", path: parent, depth, siblings }
      rows.push({ kind: "new", position: ++position, ...row })
    }
    const sorted = folder.files.sort((a, b) => compare(a.name, b.name))
    for (const { name, file } of sorted) {
      const row = { name, path: file.path, depth, siblings }
      rows.push({ kind: "file", id: file.id, position: ++position, ...row })
    }
  }
  add(root, "", 0)
  return rows
}

/** The folders a path is in, outermost first: `a/b/c.tex` is in `a`, `a/b`. */
export function foldersOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1)
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"))
}
