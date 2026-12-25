/** Writes versions of a project without end, for tests that kill it. */
import { openProjectFolder } from "../../src/index.ts"
import { version } from "../versions.ts"

const [folder, records] = process.argv.slice(2) as [string, string]
const opened = await openProjectFolder({ folder, records, project: "one" })
if (!opened.ok) throw new Error(opened.problem)
for (let number = 1; ; number++) {
  const result = await opened.folder.write(version(number))
  if (!result.ok || result.conflicts.length + result.failed.length > 0) {
    throw new Error(JSON.stringify(result))
  }
  // The test waits for the first one.
  if (number === 1) console.log("ready")
}
