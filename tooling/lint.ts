import { spawnSync } from "node:child_process"

// Typed lint keeps the types of everything it has seen, over 5 GB for the whole
// repository. Two processes, one after the other, each stay below the 4 GB that
// Node allows itself. Arguments such as `--fix` go to both.
const parts = [["apps"], [".", "--ignore-pattern", "apps/**"]]

for (const part of parts) {
  const { status } = spawnSync(
    "eslint",
    [...part, "--max-warnings", "0", ...process.argv.slice(2)],
    // A shell, because on Windows the command is a script.
    { stdio: "inherit", shell: process.platform === "win32" }
  )
  if (status !== 0) process.exitCode = 1
}
