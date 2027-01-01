/**
 * The path in the project of a file that the document names, or null for one
 * outside. Names count from `home`, the folder of the main file with a slash at
 * the end, as TeX runs there.
 */
export function pathInProject(path: string, home: string): string | null {
  const names: string[] = []
  for (const part of (home + path).split("/")) {
    if (part === "..") {
      if (names.pop() === undefined) return null
    } else if (part && part !== ".") names.push(part)
  }
  return names.join("/")
}
