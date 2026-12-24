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

interface Folder {
  folders: Map<string, Folder>
  files: { name: string; file: ProjectFile }[]
}
const emptyFolder = (): Folder => ({ folders: new Map(), files: [] })

const { compare } = new Intl.Collator("en", { numeric: true })

/**
 * The rows a tree shows, top to bottom: folders first, then files, by name.
 * Folders exist only as parts of paths, as in the project document.
 */
export function treeRows(
  files: readonly ProjectFile[],
  expandedFolders: ReadonlySet<string>
): TreeRow[] {
  const root = emptyFolder()
  for (const file of files) {
    const names = file.path.split("/")
    const name = names.pop()!
    let folder = root
    for (const part of names) {
      let child = folder.folders.get(part)
      if (!child) folder.folders.set(part, (child = emptyFolder()))
      folder = child
    }
    folder.files.push({ name, file })
  }

  const rows: TreeRow[] = []
  const add = (folder: Folder, parent: string, depth: number) => {
    const siblings = folder.folders.size + folder.files.length
    let position = 0
    const folders = [...folder.folders].sort(([a], [b]) => compare(a, b))
    for (const [name, child] of folders) {
      const path = parent + name
      const expanded = expandedFolders.has(path)
      const row = { name, path, depth, position: ++position, siblings }
      rows.push({ kind: "folder", expanded, ...row })
      if (expanded) add(child, `${path}/`, depth + 1)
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
