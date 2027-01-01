// Dumps the format of LuaLaTeX for this engine: lualatex.fmt beside it. The
// input is a folder with our TeX Live files, whose own format is for another
// engine and is not read. Every run with the same files gives the same bytes.
//
//   node format.mjs <engine> <TeX Live files> [<folder>]
//
// With a folder, the format goes there instead, under its hash as the name. Apps
// look for it there, among the TeX Live files that a server has.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { gunzipSync } from "node:zlib"
import { bundle } from "../texlive/lookup.mjs"
import { env, epoch, start } from "./texlive.mjs"

const [out, folder, target] = process.argv.slice(2)
// Emscripten also asks Node for local time during the dump.
process.env.TZ = "UTC"
Date.now = () => epoch * 1000
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const read = (name) => readFileSync(join(folder, name))
const version = read("version").toString().trim()
// The engine that these files name made their format.
const { engine } = JSON.parse(read(version))
const files = bundle(version, engine, read, sha, gunzipSync)

let log = ""
const { default: create } = await import(pathToFileURL(join(out, "luatex.mjs")))
const m = start(
  create,
  new WebAssembly.Module(readFileSync(join(out, "luatex.wasm"))),
  {
    env,
    sizes: files.sizes,
    read(path) {
      if (path.endsWith("/lualatex.fmt")) throw Error("Read another format")
      return files.read(path)
    },
    print(line) {
      log += line + "\n"
    },
  }
)
let status
try {
  status = m.callMain([
    "-no-shell-escape",
    "-halt-on-error",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-ini",
    "-jobname=lualatex",
    "lualatex.ini",
  ])
} catch (error) {
  if (error.name !== "ExitStatus") throw error
  status = error.status
}
if (status) throw Error(log.slice(-2500))
// Emscripten also sets it when TeX ends without an error.
process.exitCode = 0
const format = m.FS.readFile("lualatex.fmt")
const hash = sha(format)
writeFileSync(target ? join(target, hash) : join(out, "lualatex.fmt"), format)
console.log(hash + "  lualatex.fmt")
