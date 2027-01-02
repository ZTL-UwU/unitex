import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { gzipSync } from "node:zlib"
import { root, sha } from "./engine.mjs"

const [output] = process.argv.slice(2)
mkdirSync(output)
let stored = 0
const objects = new Set()
function put(data) {
  if (data.length > 32 * 1024 ** 2)
    throw new Error("Object exceeds server limit")
  const hash = sha(data)
  if (!objects.has(hash)) {
    writeFileSync(join(output, hash), data)
    stored += data.length
    objects.add(hash)
  }
  return hash
}

const files = JSON.parse(readFileSync("files.json"))
const { engine, names, caches } = JSON.parse(readFileSync("generated.json"))
const sources = new Map(
  Object.keys(files).map((path) => [root + "/" + path, "tree/" + path])
)
sources.set(root + "/ls-R", "tree/ls-R")
sources.set(root + "/web2c/lualatex.fmt", "tree/web2c/lualatex.fmt")
sources.set(names, "names.gz")
for (const path of caches) sources.set(path, basename(path))
const index = []
let total = 0
function pack(paths) {
  const chunks = paths.map((path) => readFileSync(sources.get(path)))
  const raw = Buffer.concat(chunks)
  total += raw.length
  const gzip = gzipSync(raw)
  const compressed = gzip.length < raw.length
  index.push([
    put(compressed ? gzip : raw),
    Number(compressed),
    paths.map((path, i) => [path, chunks[i].length]),
  ])
}

// Group small neighbours, with a separate pack for common startup files. A cache
// of a font stays alone, because documents use only a few.
const common = new Set(JSON.parse(readFileSync("common.json")))
for (const [dir, paths] of Map.groupBy(sources.keys().toArray(), (path) =>
  common.has(path) ? "startup" : caches.includes(path) ? path : dirname(path)
)) {
  let batch = [],
    size = 0
  for (const path of paths) {
    const n = statSync(sources.get(path)).size
    const limit = dir === "startup" ? 8 * 1024 ** 2 : 128 * 1024
    if (batch.length && size + n > limit) {
      pack(batch)
      batch = []
      size = 0
    }
    batch.push(path)
    size += n
  }
  if (batch.length) pack(batch)
}
const json = Buffer.from(JSON.stringify(index))
const zipped = gzipSync(json)
const manifest = {
  schema: 1,
  release: "20260301",
  engine,
  index: put(zipped),
  licences: put(gzipSync(readFileSync("licences.json"))),
}
const version = put(Buffer.from(JSON.stringify(manifest)))
writeFileSync(join(output, "version"), version + "\n")
console.log({
  version,
  ...manifest,
  files: sources.size,
  total,
  objects: objects.size,
  stored,
  indexBytes: json.length,
  indexGzip: zipped.length,
})
