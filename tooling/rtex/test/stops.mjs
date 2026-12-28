// Offline oracle only. The stop decision sees the old suffix and new
// prefix. The complete new run is used afterwards to score that decision.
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
    // Relative positions alone let HoTT edit 106 reuse stale bookmark
    // source lines in the auxiliary file. TeX can observe absolute lines.
    page.inputs = JSON.stringify(page.stack)
  }
  assert.equal(offset, rows.length)
  return { pages, names, rows, fingerprints }
}

function differences(old, next) {
  const names = new Map(),
    changed = new Set()
  function index(t, side) {
    const keys = t.names.map((key) => {
      if (!names.has(key))
        names.set(key, { key, live: false, values: [0n, 0n] })
      return names.get(key)
    })
    const words = t.rows
    const before = new BigUint64Array(words.length / 4)
    for (let i = 0; i < words.length; i += 4) {
      const r = keys[words[i]],
        f = words[i + 1]
      if (f & 8) r.always = true
      if (f & 4) {
        before[i / 4] = r.values[side]
        r.values[side] = (BigInt(words[i + 3]) << 32n) | BigInt(words[i + 2])
      }
    }
    return function rewind(p) {
      for (let i = p.start; i < p.end; i += 4) {
        const r = keys[words[i]],
          f = words[i + 1]
        if (!side) r.live = !!(f & 1) || (!(f & 2) && r.live)
        if (f & 4) {
          r.values[side] = before[i / 4]
          if (r.values[0] !== r.values[1]) changed.add(r)
          else changed.delete(r)
        }
      }
      if (!side) for (const id of p.missing) keys[id].live = true
    }
  }
  const left = index(old, 0),
    right = index(next, 1)
  for (const r of names.values())
    if (r.values[0] !== r.values[1]) changed.add(r)
  const blockers = []
  for (let i = old.fingerprints.length - 1; i >= 0; i--) {
    const a = old.pages[i],
      b = next.pages[i]
    const first = [...changed].find((r) => r.always || r.live)
    blockers[i] =
      (a.risks | b.risks) & ~3 || a.unsupported || b.unsupported
        ? "risk"
        : a.inputs !== b.inputs
          ? "input"
          : JSON.stringify(a.boundary) !== JSON.stringify(b.boundary)
            ? "boundary"
            : first
              ? "key " + first.key
              : null
    left(a)
    right(b)
  }
  return blockers
}

// Apply the old suffix to the new prefix. Appends move with their file,
// including writes during close. Fail if a non-append write occurs.
function auxiliary(pages) {
  const files = new Map()
  for (const page of pages)
    for (const [path, generation, at, base64] of page.writes) {
      if (at === null) files.set(path, { generation, parts: [] })
      else {
        const file = files.get(path)
        assert.equal(file.generation, generation, path)
        file.parts.push(Buffer.from(base64, "base64"))
      }
    }
  return new Map(
    [...files].map(([path, file]) => [path, Buffer.concat(file.parts)])
  )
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
  const blocked = differences(old, next)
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
  if (stop >= 0) {
    assert.ok(stop >= last, "wrong page after " + (stop + 1) + " for " + e.i)
    const replayed = auxiliary([
      ...next.pages.slice(0, stop + 1),
      ...old.pages.slice(stop + 1),
    ])
    const expected = auxiliary(next.pages)
    assert.deepEqual([...replayed.keys()].sort(), [...expected.keys()].sort())
    for (const [path, bytes] of expected)
      assert.ok(
        replayed.get(path).equals(bytes),
        "wrong " + path + " for " + e.i
      )
  }
  return {
    start: start + 1,
    last: last + 1,
    stop: stop + 1,
    fast: stop >= 0 && stop - last <= 3,
    cause: blocked.slice(last, last + 4),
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
