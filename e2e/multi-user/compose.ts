import { execFile } from "node:child_process"
import { promisify } from "node:util"

const run = promisify(execFile)

export const compose = (...args: string[]) => composeUntil(null, ...args)

/** Breaks off when `signal` says so. */
export async function composeUntil(
  signal: AbortSignal | null,
  ...args: string[]
) {
  const project = process.env.B9_PROJECT
  if (!project || !/^unitex-b9-[a-f0-9]{24}$/.test(project))
    throw new Error("Start with bun run test:multi-user")
  const { stdout } = await run(
    "docker",
    [
      "compose",
      "--project-name",
      project,
      "--env-file",
      "/dev/null",
      "-f",
      "compose.yaml",
      "-f",
      "e2e/multi-user/compose.yaml",
      ...args,
    ],
    { maxBuffer: 8 * 1024 * 1024, ...(signal && { signal }) }
  )
  return stdout
}
