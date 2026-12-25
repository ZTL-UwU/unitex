import { mkdirSync, realpathSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

import { programFolders, realPath } from "../src/environment.ts"
import { temporaryFolder } from "./harness.ts"

test.skipIf(process.platform === "win32")(
  "a project that does not exist yet is not searched for programs",
  async () => {
    const root = realpathSync(temporaryFolder())
    mkdirSync(join(root, "real"))
    symlinkSync(join(root, "real"), join(root, "link"))
    // As on macOS, where /var is a link to /private/var.
    const project = await realPath(join(root, "link/later/project"))
    expect(project).toBe(join(root, "real/later/project"))
    const folder = join(root, "real/later/project/bin")
    expect(await programFolders([folder], [project])).not.toContain(folder)
  }
)
