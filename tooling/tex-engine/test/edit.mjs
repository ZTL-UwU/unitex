// One full run per distinct revision, without early exits. Sample the last
// four typed characters and the four deletes that undo them, and one pair
// adding and removing a paragraph at each of two early, middle and late sites.
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { zstdCompressSync } from "node:zlib"
import { execFileSync } from "node:child_process"
import { book, run } from "./book.mjs"
import { fixture } from "./fixture.mjs"

const [out, fixtures, name, root, revision, customEdits] = process.argv.slice(2)
const edits = JSON.parse(
  readFileSync(customEdits || join(fixtures, name + "-edits.json"))
)
const dir = join(root, name)
const sha = (b) => createHash("sha256").update(b).digest("hex")
const read = fixture(out, fixtures)
if (revision === "plan") {
  const sample = []
  if (customEdits) {
    for (let i = 0; i < edits.length; i++) sample.push(i)
  } else {
    for (const station of [1, 2, 3, 4, 6, 7]) {
      const first = (kind) =>
        edits.findIndex((e) => e.station === station && e.kind === kind)
      const d = first("delete"),
        p = first("line-add")
      for (let i = d - 4; i < d + 4; i++) sample.push(i)
      sample.push(p, p + 1)
    }
  }
  const wanted = new Set(sample.flatMap((i) => [i, i + 1]))
  const files = new Map(),
    data = read(name + ".bin")
  let at = 0
  for (const [path, size] of JSON.parse(read(name + ".json")).files) {
    if (path.startsWith("/doc/") && path.endsWith(".tex"))
      files.set(path.slice(5), data.toString("utf8", at, at + size))
    at += size
  }
  const unique = new Map(),
    ids = []
  for (const [i, e] of edits.entries()) {
    if (wanted.has(i)) {
      const key = sha(JSON.stringify([...files]))
      if (!unique.has(key)) unique.set(key, i)
      ids[i] = unique.get(key)
    }
    const t = files.get(e.path)
    files.set(e.path, t.slice(0, e.start) + e.insert + t.slice(e.end))
  }
  if (wanted.has(edits.length)) {
    const key = sha(JSON.stringify([...files]))
    if (!unique.has(key)) unique.set(key, edits.length)
    ids[edits.length] = unique.get(key)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, "plan.json"),
    JSON.stringify(
      sample.map((i) => ({
        i: i + 1,
        from: ids[i],
        to: ids[i + 1],
        ...edits[i],
      }))
    )
  )
  console.log([...unique.values()].join(" "))
} else {
  const { default: create } = await import(join(out, "luatex.mjs"))
  const h = await book({ name, edits: edits.slice(0, +revision) }, read, create)
  const pages = [],
    names = new Map(),
    chunks = []
  function intern(key) {
    if (!names.has(key)) names.set(key, names.size)
    return names.get(key)
  }
  function writes(items) {
    return items.map((w) => [
      w.path,
      w.generation,
      w.truncate ? null : w.at,
      w.bytes ? Buffer.from(w.bytes).toString("base64") : null,
    ])
  }
  const stats = run(
    h,
    Infinity,
    ({ page, record, writes: tail, tail: endTail, reason }) => {
      if (reason === "end") {
        pages.push({
          writes: writes(tail),
          reads: endTail.reads,
          auxLines: endTail.auxLines,
          close: endTail.close,
          missing: endTail.missing.map(intern),
        })
        return
      }
      if (!page || !record) throw Error("Expected a page")
      const stack = h.api
        .save()
        .streams.filter((s) => s?.file)
        .map((s) => [s.path, s.line, s.file.starts.length - s.line])
      const words = new Uint32Array(record.rows.length * 4)
      let i = 0
      for (const r of record.rows) {
        words[i++] = intern(r.key)
        words[i++] = r.flags
        words[i++] = r.lo
        words[i++] = r.hi
      }
      chunks.push(Buffer.from(words.buffer))
      pages.push({
        stack,
        rows: record.rows.length,
        missing: page.missing.map(intern),
        risks: record.risks,
        unsupported: page.unsupported.length,
        boundary: [record.boundary.lo, record.boundary.hi, record.streams],
        pdfFinal: [record.pdfFinal.lo, record.pdfFinal.hi],
        auxLines: record.auxLines,
        reads: page.reads,
        glyphs: sha(page.bytes),
        links: sha(JSON.stringify([page.links, page.destinations])),
        writes: writes(page.writes),
      })
    }
  )
  if (
    stats.unknown ||
    pages.some((p) => p.unsupported || p.risks & ~3) ||
    !pages.at(-1).close
  )
    throw Error("Unsupported page or incomplete trace")
  const pdf = h.m.FS.readFile(h.main.replace(/tex$/, "pdf"))
  const fingerprints = JSON.parse(
    execFileSync(
      process.env.PYTHON ?? "python3",
      [join(import.meta.dirname, "pdf-pages.py")],
      { input: pdf }
    )
  )
  if (fingerprints.length !== stats.pages) throw Error("Page count mismatch")
  const base = join(dir, revision)
  writeFileSync(base + ".bin", zstdCompressSync(Buffer.concat(chunks)))
  writeFileSync(
    base + ".json",
    zstdCompressSync(
      Buffer.from(
        JSON.stringify({ names: [...names.keys()], pages, fingerprints })
      )
    )
  )
  console.log(name, revision, stats.ms, stats.pages, stats.unknown, [
    ...new Set(pages.slice(0, -1).map((p) => p.risks)),
  ])
}
