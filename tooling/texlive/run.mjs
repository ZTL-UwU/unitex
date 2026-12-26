// The child has no network permission. Its only way to get a TeX file is
// to send a hash to the parent, which answers with length-prefixed bytes.
import {
  readSync,
  writeSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs"
import { join, relative } from "node:path"
import { gunzipSync } from "node:zlib"
import { engine, sha } from "./engine.mjs"
import { bundle } from "./lookup.mjs"

function receive(size) {
  const data = Buffer.alloc(size)
  for (let at = 0; at < size;) {
    const n = readSync(0, data, at, size - at)
    if (!n) throw new Error("Server connection closed")
    at += n
  }
  return data
}

const [folder, version, ...projects] = process.argv.slice(2)
const host = await engine(folder)
const files = bundle(
  version,
  host.hash,
  (hash) => {
    writeSync(1, hash + "\n")
    return receive(receive(4).readUInt32LE())
  },
  sha,
  gunzipSync
)
for (const project of projects) {
  const input = new Map()
  for (const entry of readdirSync(project, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    input.set(relative(project, path), readFileSync(path))
  }
  for (let pass = 1; pass <= 2; pass++) {
    const fs = host.run(files.sizes, files.read, input, [
      "-fmt=lualatex",
      "main.tex",
    ])
    for (const name of ["main.aux", "main.out", "main.toc"]) {
      if (fs.analyzePath(name).exists) input.set(name, fs.readFile(name))
    }
    writeFileSync(
      join(project, "wasm" + pass + ".pdf"),
      fs.readFile("main.pdf")
    )
    writeSync(1, "done\n")
  }
}
