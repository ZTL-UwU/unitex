import { projectPath, type SnapshotFile } from "@unitex/project-model"

const file = (path: string, text: string): SnapshotFile => ({
  path: projectPath(path),
  content: { kind: "text", text },
})

/** A project that is another one for every number. */
export function version(number: number): SnapshotFile[] {
  const files = Array.from({ length: 12 }, (_, index) =>
    file(`fig${index % 3}/${index}.tex`, `${number} `.repeat(20_000))
  )
  // Comes and goes, with its folder.
  if (number % 2 === 0) files.push(file("sometimes/a.tex", String(number)))
  return files
}
