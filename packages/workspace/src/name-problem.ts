import { foldersOf } from "@unitex/app-ui"
import {
  parseProjectPath,
  pathClashKey,
  type OperationProblem,
  type ProjectFile,
  type ProjectPath,
} from "@unitex/project-model"

/**
 * What a project with these files would refuse if a new file, or one of its
 * files or folders, got this path. For names that people still type: only the
 * project's own operations decide.
 */
export function findNameProblem(
  files: readonly Pick<ProjectFile, "id" | "path">[],
  path: string,
  item: { kind: "file"; id: string } | { kind: "folder"; path: string } | null
): OperationProblem | null {
  const moves = (file: Pick<ProjectFile, "id" | "path">) =>
    item?.kind === "file"
      ? file.id === item.id
      : item !== null && file.path.startsWith(`${item.path}/`)
  const moved = files.filter(moves)
  if (item && moved.length === 0) return { type: "not-found" }

  const parsed = parseProjectPath(path)
  if (!parsed.ok) return { type: "path", path, problem: parsed.problem }
  let wanted = [parsed.path]
  if (item?.kind === "folder") {
    if (parsed.path.startsWith(`${item.path}/`)) return { type: "into-itself" }
    wanted = []
    for (const file of moved) {
      const target = parsed.path + file.path.slice(item.path.length)
      const result = parseProjectPath(target)
      if (!result.ok) {
        return { type: "path", path: target, problem: result.problem }
      }
      wanted.push(result.path)
    }
  }

  /** By clash key, the files that stay and a file in each of their folders. */
  const taken = new Map<string, ProjectPath>()
  const folders = new Map<string, ProjectPath>()
  for (const file of files) {
    if (moves(file)) continue
    const key = pathClashKey(file.path)
    taken.set(key, file.path)
    for (const folder of foldersOf(key)) folders.set(folder, file.path)
  }
  for (const path of wanted) {
    const key = pathClashKey(path)
    const inTheWay = [key, ...foldersOf(key)].find((key) => taken.has(key))
    const existing = inTheWay ? taken.get(inTheWay) : folders.get(key)
    if (existing) return { type: "clash", path, existing }
  }
  return null
}
