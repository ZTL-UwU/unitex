// Does what the main file says, and ignores signals that ask it to stop.
import { spawn } from "node:child_process"
import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const options = process.argv.slice(2).filter((option) => /^--/.test(option))
const [out, , main] = process.argv.slice(2 + options.length)
const [mode, depth = "0"] = main.startsWith("depth-")
  ? ["wait", main.slice("depth-".length)]
  : readFileSync(main, "utf8").trim().split(" ")

process.on("SIGTERM", () => {})
process.on("SIGINT", () => {})
appendFileSync(join(out, "..", "pids"), `${process.pid}\n`)

if (Number(depth) > 0) {
  const next = `depth-${Number(depth) - 1}`
  const args = [fileURLToPath(import.meta.url), out, "x", next]
  spawn(process.execPath, args, { stdio: "inherit" })
}
if (mode === "print") {
  const line = `${"x".repeat(1000)}\n`.repeat(60)
  const print = () => process.stdout.write(line, print)
  print()
} else if (mode === "write") {
  const data = "x".repeat(2 ** 20)
  setInterval(() => appendFileSync(join(out, "big"), data), 5)
} else if (mode === "leave") {
  // Ends at once, but what it started goes on.
  setTimeout(() => process.exit(1), 300)
} else {
  console.log("waiting")
  setInterval(() => {}, 1000)
}
