// Reuse the inputs from the existing bundle, never its format. The Node
// harness expects "host.*", so use a temporary pair of hard links.
import {
  readFileSync,
  writeFileSync,
  linkSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { engine, epoch, sha } from "../../texlive/engine.mjs"
import { bundle } from "../../texlive/lookup.mjs"
const [out, folder] = process.argv.slice(2)
// Emscripten also asks the Node runtime for local time during the dump.
process.env.TZ = "UTC"
Date.now = () => epoch * 1000
const read = (name) => readFileSync(join(folder, name))
const tl = bundle(
  read("version").toString().trim(),
  sha(readFileSync(join(out, "host.wasm"))),
  read,
  sha,
  gunzipSync
)
const tmp = mkdtempSync(join(out, "init-"))
try {
  for (const ext of ["mjs", "wasm"])
    linkSync(join(out, "live." + ext), join(tmp, "host." + ext))
  const host = await engine(tmp)
  const init = host.run(
    tl.sizes,
    tl.read,
    [],
    ["-ini", "-jobname=lualatex", "lualatex.ini"]
  )
  const fmt = init.readFile("/doc/lualatex.fmt")
  writeFileSync(join(out, "live-lualatex.fmt"), fmt)
  console.log(sha(fmt), " live-lualatex.fmt")
} finally {
  rmSync(tmp, { recursive: true })
}
