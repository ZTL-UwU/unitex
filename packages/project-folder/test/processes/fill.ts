/** Writes more than fits on the small disk that the test has made. */
import { readdirSync, statSync } from "node:fs"
import path from "node:path"

import { projectPath, type SnapshotFile } from "@unitex/project-model"

import { openProjectFolder } from "../../src/index.ts"

const [folder, records] = process.argv.slice(2) as [string, string]
const opened = await openProjectFolder({ folder, records, project: "one" })
if (!opened.ok) throw new Error(opened.problem)
const files = (length: number, text: string): SnapshotFile[] => [
  {
    path: projectPath("a.bin"),
    content: { kind: "text", text: "x".repeat(length) },
  },
  { path: projectPath("z.tex"), content: { kind: "text", text } },
]
await opened.folder.write(files(100_000, "1"))
const full = await opened.folder.write(files(2_000_000, "1"))
console.log(
  JSON.stringify({
    full,
    files: readdirSync(folder).sort(),
    size: statSync(path.join(folder, "a.bin")).size,
    after: await opened.folder.write(files(200_000, "3")),
  })
)
await opened.folder.close()
