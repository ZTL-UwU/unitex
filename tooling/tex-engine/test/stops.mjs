// Offline oracle only. The stop decision sees the old suffix and new
// prefix. The complete new run is used afterwards to score that decision.
// Separate decisions for page reuse ("all later pages stay the same") and
// auxiliary-file reuse ("all spliced auxiliary bytes stay the same").
import { checkFiles } from "./repairs.mjs"
import { differences } from "./reuse.mjs"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import assert from "node:assert/strict"

const [root, name, limit] = process.argv.slice(2)
const dir = join(root, name)
const plan = JSON.parse(readFileSync(join(dir, "plan.json"))).slice(
  0,
  +limit || Infinity
)

function read(id) {
  const load = (ext) => zstdDecompressSync(readFileSync(join(dir, id + ext)))
  const { pages, names, fingerprints } = JSON.parse(load(".json"))
  const data = load(".bin")
  const rows = new Uint32Array(
    data.buffer,
    data.byteOffset,
    data.byteLength / 4
  )
  let offset = 0
  for (const page of pages.slice(0, -1)) {
    page.start = offset
    offset += 4 * page.rows
    page.end = offset
    // Compare open sources by canonical path and remaining lines. Absolute
    // line numbers are tracked separately through 0x80030000 + level rows.
    page.inputs = JSON.stringify(page.stack.map(([p, , rem]) => [p, rem]))
  }
  assert.equal(offset, rows.length)
  return { pages, names, rows, fingerprints }
}

function checkOffsets(pages) {
  const sizes = new Map()
  for (const p of pages)
    for (const [path, , at, bytes] of p.writes) {
      if (at === null) sizes.set(path, 0)
      else {
        assert.equal(sizes.get(path), at, path)
        sizes.set(path, at + Buffer.byteLength(bytes, "base64"))
      }
    }
}

function compare(e) {
  const old = read(e.from),
    next = read(e.to)
  checkOffsets(old.pages)
  checkOffsets(next.pages)
  const n = next.fingerprints.length
  if (old.fingerprints.length !== n) return { cause: "length" }
  const start = next.pages.findIndex((p) =>
    p.stack?.some(
      ([path, line]) =>
        path === "/doc/" + e.path &&
        line > e.line + e.insert.split("\n").length - 1
    )
  )
  if (start < 0) return { cause: "input" }
  const { blockers: blocked, fileInfo } = differences(old, next, {
    terminalClose: true,
  })
  const stop = blocked.findIndex((why, i) => !why && i >= start && i < n - 1)
  let last = start
  for (let i = 0; i < n; i++) {
    const a = old.pages[i],
      b = next.pages[i]
    if (
      a.glyphs !== b.glyphs ||
      a.links !== b.links ||
      old.fingerprints[i] !== next.fingerprints[i]
    )
      last = i
  }
  let repair = null
  if (stop >= 0) {
    assert.ok(stop >= last, "wrong page after " + (stop + 1) + " for " + e.i)
    repair = checkFiles(old.pages, next.pages, stop, fileInfo[stop], e)
  }
  return {
    start: start + 1,
    last: last + 1,
    stop: stop + 1,
    fast: stop >= 0 && stop - last <= 3,
    repair,
    cause: blocked.slice(last, last + 4),
    atLimit: last + 3 < n - 1 ? blocked[last + 3] : "end",
  }
}

let fast = 0,
  stops = 0
for (const e of plan) {
  const result = compare(e)
  if (result.fast) fast++
  if (result.stop) stops++
  console.log(JSON.stringify({ edit: e.i, kind: e.kind, ...result }))
}
console.log(name, { count: plan.length, fast, stops })
