/** Writes one file and prints the result. */
import { projectPath } from "@unitex/project-model"

import { openProjectFolder } from "../../src/index.ts"

const [folder, records, file] = process.argv.slice(2) as [
  string,
  string,
  string,
]
const opened = await openProjectFolder({ folder, records, project: "one" })
if (!opened.ok) throw new Error(opened.problem)
const path = projectPath(file)
const content = { kind: "text" as const, text: "text" }
console.log(JSON.stringify(await opened.folder.write([{ path, content }])))
await opened.folder.close()
