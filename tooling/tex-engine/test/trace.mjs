// Runs of small documents that reuse.mjs can compare.
import assert from "node:assert/strict"
import { job } from "./job.mjs"

/** Runs a small document, and keeps what each page did. */
export const runJob = (body, inputs = {}) => {
  const j = job(body, inputs)
  const stacks = []
  for (;;) {
    const r = j.api.step(
      stacks.length === 0 && j.pages.length === 0
        ? ["--ini", "--interaction=nonstopmode", "--halt-on-error", "main.tex"]
        : undefined
    )
    assert.ok(!r.status, j.log.join("\n"))
    if (r.reason === "end") return { ...j, stacks, tail: r }
    stacks.push(
      j.api
        .save()
        .streams.filter((s) => s?.file)
        .map((s) => [s.path, s.line, s.file.starts.length - s.line])
    )
  }
}

/** The run in the same representation as the traces of the books. */
export function trace(run) {
  const names = new Map(),
    words = []
  function intern(key) {
    if (!names.has(key)) names.set(key, names.size)
    return names.get(key)
  }
  const pages = run.records.map((r, i) => {
    const { reads, writes, missing, unsupported } = run.pages[i]
    const start = words.length
    for (const row of r.rows)
      words.push(intern(row.key), row.flags, row.lo, row.hi)
    return {
      start,
      end: words.length,
      missing: missing.map(intern),
      boundary: [r.boundary.lo, r.boundary.hi, r.streams],
      inputs: JSON.stringify(run.stacks[i].map(([p, , n]) => [p, n])),
      // The SyncTeX cases inspect the read guard independently of the
      // host's blanket refusal to reuse a sidecar.
      risks: r.risks & ~65536,
      unsupported: unsupported.length,
      auxLines: r.auxLines,
      reads,
      writes: writes.map((w) => [
        w.path,
        w.generation,
        w.truncate ? null : w.at,
        w.bytes && Buffer.from(w.bytes).toString("base64"),
      ]),
    }
  })
  const end = run.tail.tail
  pages.push({
    ...end,
    close: { ...end.close, risks: end.close.risks & ~65536 },
    missing: end.missing.map(intern),
  })
  return { pages, rows: Uint32Array.from(words), names: [...names.keys()] }
}
