import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer, type AddressInfo } from "node:net"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { compose, composeUntil } from "./compose.ts"

const random = (bytes: number) => randomBytes(bytes).toString("hex")
const listener = createServer().listen(0, "127.0.0.1")
await once(listener, "listening")
const { port } = listener.address() as AddressInfo
listener.close()
Object.assign(process.env, {
  B9_PROJECT: "unitex-b9-" + random(12),
  UNITEX_BIND_ADDRESS: "127.0.0.1",
  UNITEX_PORT: String(port),
  UNITEX_URL: "http://127.0.0.1:" + port,
  UNITEX_SECRET: random(32),
  POSTGRES_PASSWORD: random(24),
  DATABASE_URL: "",
})

const interrupted = new AbortController()
let tests: ReturnType<typeof spawn> | undefined
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    interrupted.abort()
    process.exitCode = signal === "SIGINT" ? 130 : 143
    tests?.kill(signal)
  })
}

try {
  console.log("Starting", process.env.B9_PROJECT)
  const start = ["up", "--build", "--wait", "--wait-timeout", "90"]
  await composeUntil(interrupted.signal, ...start)
  const setupCode = /setup code: (\S+)/.exec(
    await composeUntil(interrupted.signal, "logs", "--no-color", "server")
  )?.[1]
  if (!setupCode) throw new Error("Missing setup code")
  const origin = process.env.UNITEX_URL!
  const response = await fetch(origin + "/api/v1/sign-up", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      name: "Admin",
      email: "admin@example.com",
      password: random(20),
      setupCode,
    }),
    signal: interrupted.signal,
  })
  if (!response.ok) throw new Error("Setup failed: " + response.status)
  if (!interrupted.signal.aborted) {
    tests = spawn(
      // Not another one that is installed on the computer.
      join(import.meta.dirname, "../../node_modules/.bin/playwright"),
      [
        "test",
        "-c",
        "e2e/multi-user/playwright.config.ts",
        ...process.argv.slice(2),
      ],
      { stdio: "inherit" }
    )
    const [code] = await once(tests, "exit")
    process.exitCode ||= code ?? 1
  }
} catch (error) {
  if (!interrupted.signal.aborted) {
    console.error(error)
    process.exitCode = 1
  }
} finally {
  if (process.exitCode && !interrupted.signal.aborted) {
    const folder = join(import.meta.dirname, "../../test-results/multi-user")
    await mkdir(folder, { recursive: true })
    await compose("logs", "--no-color")
      .then((logs) => writeFile(join(folder, "compose.log"), logs))
      .catch(console.error)
  }
  await compose("down", "--volumes", "--rmi", "local")
}
