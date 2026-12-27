import { baseName } from "./file-name.tsx"
import type { TreeItem } from "./file-tree.tsx"
import { foldersOf, type TreeRow } from "./tree-rows.ts"

/** The folder that a row stands for, or "" for the root: a file is in its own. */
export const folderAt = (row: TreeRow | null): string =>
  row?.kind === "folder" ? row.path : (foldersOf(row?.path ?? "").at(-1) ?? "")

/** Whether a row is the folder, or somewhere in it. Everything is in "". */
export const isWithin = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`)

/**
 * The path that something gets when it is dropped on a folder, or "" for the
 * root. Null if it is there already, or would be inside of itself. Whether the
 * path is free is for the project to say.
 */
export function movedPath(item: TreeItem, folder: string): string | null {
  if (item.kind === "folder" && folder && isWithin(folder, item.path)) {
    return null
  }
  const name = baseName(item.path)
  const path = folder ? `${folder}/${name}` : name
  return path === item.path ? null : path
}
