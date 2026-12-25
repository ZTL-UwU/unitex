import { spawn, type ChildProcess } from "node:child_process"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

export interface Command {
  /** An absolute path. */
  program: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

export interface RunOptions {
  /** Ends the command and everything it started, at once. */
  signal: AbortSignal
  /** What it prints, errors included. */
  onOutput(chunk: Uint8Array): void
}

const isWindows = process.platform === "win32"

/** How long to wait for something that should happen at once. */
const patienceMs = 2000

/**
 * Runs a command without a shell and returns its exit code, or null if a signal
 * ended it. When the promise settles, nothing that the command started runs any
 * more. The one exception is a program that left its process group on purpose,
 * which a document can only start if shell escape is on.
 *
 * On Linux and macOS, the same is true shortly after the app ends or crashes.
 */
export async function runCommand(
  { program, args, cwd, env }: Command,
  { signal, onOutput }: RunOptions
): Promise<number | null> {
  signal.throwIfAborted()
  const child = spawn(program, args, {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // Makes a process group of its own, which can be ended as a whole.
    detached: !isWindows,
    windowsHide: true,
  })
  child.stdout.on("data", onOutput)
  child.stderr.on("data", onOutput)
  const closed = new Promise((resolve) => child.once("close", resolve))
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve)
    child.once("error", reject)
  })
  const { pid } = child
  if (pid === undefined) return exited

  const guard = isWindows ? null : startGuard(pid)
  let stopped: Promise<void> | undefined
  const stop = () => {
    stopped ??= stopTree(child, pid)
  }
  signal.addEventListener("abort", stop)
  // It can have happened during the calls above.
  if (signal.aborted) stop()
  try {
    return await exited
  } finally {
    signal.removeEventListener("abort", stop)
    if (!isWindows) await stopGroup(pid)
    await stopped
    guard?.kill("SIGKILL")
    // What left the group could hold the pipes open.
    await Promise.race([closed, delay(patienceMs, null, { ref: false })])
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

/** What is left of the group. Usually nothing, and this takes no time. */
async function stopGroup(pid: number) {
  const end = Date.now() + patienceMs
  while (killGroup(pid) && Date.now() < end) await delay(2)
}

/** Whether there was a group. */
function killGroup(pid: number): boolean {
  try {
    process.kill(-pid, "SIGKILL")
    return true
  } catch {
    return false
  }
}

async function stopTree(child: ChildProcess, pid: number) {
  if (!isWindows) {
    killGroup(pid)
    return
  }
  // Windows has no groups. This follows the parents, so it must come first.
  const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32")
  const taskkill = spawn(
    join(system, "taskkill.exe"),
    ["/PID", String(pid), "/T", "/F"],
    { stdio: "ignore", windowsHide: true, cwd: system }
  )
  await new Promise<unknown>((resolve) => {
    taskkill.once("error", resolve)
    taskkill.once("exit", resolve)
  })
  child.kill()
}

/**
 * Ends the group when the app ends, however that happens: then the pipe closes
 * that this process reads from. The script is fixed and gets only a number.
 */
function startGuard(pid: number): ChildProcess {
  const script = 'read -r line; kill -s KILL -- "-$1"'
  const guard = spawn("/bin/sh", ["-c", script, "sh", String(pid)], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
    cwd: "/",
    env: {},
  })
  guard.on("error", () => {})
  return guard
}
