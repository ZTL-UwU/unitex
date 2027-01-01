/** Without `.` and `..`. Null if it leads out of the folder that it starts in. */
export function plainInside(path: string): string | null {
  const names: string[] = []
  for (const part of path.split("/")) {
    if (part === "..") {
      if (names.pop() === undefined) return null
    } else if (part && part !== ".") names.push(part)
  }
  return names.join("/")
}

/**
 * The path in the project of a file that the document names, or null for one
 * outside. TeX runs in the project's folder and not in `home`, that of the main
 * file, with a slash at the end. So `../` would lead out of the project, where the
 * document means a folder beside that of the main file.
 */
export const pathInProject = (path: string, home: string): string | null =>
  plainInside(path) ?? plainInside(home + path)
