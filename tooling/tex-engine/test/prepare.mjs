// Collect the files used by one trusted book, including settled auxiliary
// inputs. Unread TeX Live files still participate in directory listings.
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { gunzipSync } from "node:zlib"
import { engine, env, epoch, sha } from "../../texlive/engine.mjs"
import { bundle } from "../../texlive/lookup.mjs"

const [out, fixtures, folder, name, doc] = process.argv.slice(2)
const main = name === "hott" ? "hott-flat.tex" : "main.tex"
const host = await engine(out)
const read = (file) => readFileSync(join(folder, file))
const tl = bundle(
  read("version").toString().trim(),
  host.hash,
  read,
  sha,
  gunzipSync
)
const files = new Map(),
  inputs = []
for (const entry of readdirSync(doc, {
  recursive: true,
  withFileTypes: true,
})) {
  if (!entry.isFile()) continue
  const path = join(entry.parentPath, entry.name)
  const key = relative(doc, path)
  if (key.startsWith(".git/") || key === main.replace(/tex$/, "pdf")) continue
  const bytes = readFileSync(path)
  inputs.push([key, bytes])
  files.set("/doc/" + key, bytes)
}
Date.now = () => epoch * 1000
host.run(
  tl.sizes,
  (p) => {
    const bytes = tl.read(p)
    files.set(p, bytes)
    return bytes
  },
  inputs,
  ["-fmt=lualatex", main]
)
writeFileSync(
  join(fixtures, name + ".json"),
  JSON.stringify({
    main,
    env,
    sizes: [...tl.sizes],
    files: Array.from(files, ([p, b]) => [p, b.length]),
  })
)
writeFileSync(join(fixtures, name + ".bin"), Buffer.concat([...files.values()]))
