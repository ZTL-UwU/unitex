/**
 * The app with live reload: Vite serves the page, and a change to the main
 * process or the preload script starts the app again.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { join } from "node:path"
import electron from "electron"
import { build, createServer } from "vite"

const folder = join(import.meta.dirname, "node_modules/.cache/dev")
// Always the same address, because the page's projects belong to it.
const server = await createServer({
  server: { host: "127.0.0.1", port: 5180, strictPort: true },
})
await server.listen()
const address = server.resolvedUrls!.local[0]!.replace(/\/$/, "")

let app: ChildProcess | null = null
function start() {
  app?.removeAllListeners("exit").kill()
  // In Node, the package is the path of the program.
  app = spawn(electron as unknown as string, [join(folder, "main.cjs")], {
    stdio: "inherit",
  })
  app.on("exit", () => process.exit())
}

await build({
  configFile: "vite.main.config.ts",
  define: { __DEV_SERVER__: JSON.stringify(address) },
  build: { outDir: folder, watch: {} },
  plugins: [{ name: "start-app", writeBundle: start }],
})
