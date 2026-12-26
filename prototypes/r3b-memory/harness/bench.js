// The 555 edits of S2 (same places, same seed) for a session in two workers.
// `open({ core, passes })` gets functions to post to them; events come in through `on`.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), enc = new TextEncoder()
export const SITES = {
  howell: { early: ["ch_background.tex"], middle: ["ch_optimization_dynamics.tex", "ch_calipso.tex"], late: ["ch_contact_implicit_control.tex", "ch_predictive_sampling.tex"] },
  fpga: { early: ["intro.tex", "fir.tex"], middle: ["fft.tex", "sparse_matrix_vector.tex"], late: ["sorting.tex", "huffman_encoding.tex", "bnn.tex"] },
  hott: { early: ["preliminaries.tex"], middle: ["induction.tex", "hits.tex"], late: ["categories.tex", "setmath.tex", "reals.tex"] },
}
export const MAIN = { howell: "main.tex", fpga: "main.tex", hott: "hott-flat.tex" }
function random(seed) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
/** Offsets in the text at a space between two plain words, and just inside inline maths. */
function places(text) {
  const prose = [], math = []; let at = 0, environment = 0
  for (const line of text.split("\n")) {
    if (/\\begin\{(?!document|abstract)/.test(line)) environment++
    if (environment === 0 && /^[A-Z][^%\\]{40,}/.test(line)) {
      let depth = 0, dollar = false
      for (let i = 0; i < line.length; i++) {
        const char = line[i]
        if (char === "\\") { i++; continue }
        if (char === "%") break
        if (char === "{") depth++
        else if (char === "}") depth--
        else if (char === "$") { dollar = !dollar; if (dollar && line[i + 1] !== "$" && depth === 0) math.push(at + i + 1) }
        else if (char === " " && depth === 0 && !dollar && /[a-z]{2}/.test(line.slice(i - 2, i)) && /[a-z]{2}/.test(line.slice(i + 1, i + 3))) prose.push(at + i)
      }
    }
    if (/\\end\{(?!document|abstract)/.test(line)) environment = Math.max(0, environment - 1)
    at += line.length + 1
  }
  return { prose, math }
}
const endOfLine = (text, offset) => { const end = text.indexOf("\n", offset); return end < 0 ? text.length : end }

/** What a page knows of its session: texts, and which edits it shows already. */
export class Client {
  files = new Map(); records = []; events = []; layouts = []; logs = []; slow = []; passes = []; next = 1; waiting = new Map(); converged = false; onLayout = []; stats = {}
  constructor(post, now, log) { this.post = post; this.now = now; this.log = log }
  on(m) {
    if (m.log) { this.logs.push(m.log); this.log?.(m.log) }
    if (m.slow) this.slow.push([Math.round(m.slow), m.kind])
    if (m.pass) this.passes.push([Math.round(m.pass), Math.round(m.longest), m.bytes, m.code, m.from, m.check])
    if (m.stats) this.onStats?.(m.stats)
    if (m.edited) { const e = this.waiting.get(m.edited) ?? this.records[m.edited - 1], r = JSON.parse(m.result); e.took = m.took; e.revision = r.source_revision; e.edit = r.edit_id; e.routed = r.routed; e.reasons = r.reasons; e.error = r.error; e.need = new Set([...(r.outcome?.touched ?? []), ...(r.outcome?.added ?? []), ...(r.outcome?.removed ?? [])].map(String)); if (r.routed !== "fast") e.need.add("a layout"); if (this.waiting.size === 0) this.idle?.() }
    if (m.event) {
      const at = this.now(), v = JSON.parse(m.event)
      // Shown is an edit when every paragraph that it touched, added or removed is up to date.
      if (v.event === "ParagraphUpdate") for (const [id, e] of this.waiting) { if (e.edit !== undefined && e.edit <= v.edit_id && e.need.delete(String(v.par_id))) { if (v.status === "error") e.failed = true; if (e.need.size === 0) this.shown(id, e, at, "live", v.timing) } }
      if (v.event === "LayoutUpdate") {
        this.layouts.push({ at, pages: v.pages_total, changed: v.pages_changed.length, state: v.convergence.state, passes: v.passes, wall: v.wall_ms, revision: v.versions.source_revision, bytes: m.dls.reduce((a, d) => a + d.byteLength, 0), took: m.took })
        for (const d of this.held ?? []) if (d.byteLength) d.buffer.transfer?.(0); this.held = m.dls
        this.converged = v.convergence.state === "Converged" || v.convergence.state === "PassLimitReached"
        for (const [id, e] of this.waiting) if (e.revision !== undefined && e.revision <= v.versions.source_revision) this.shown(id, e, at, "layout")
        for (const f of this.onLayout.splice(0)) f(v)
      }
      if (v.event === "BackgroundScheduled") { const e = this.records.find((e) => e.edit === v.edit_id); if (e) { e.waits = v.reasons; e.need?.add("a layout") } }
      if (v.event === "EngineState") this.events.push([Math.round(at), v.state, v.reason])
    }
  }
  shown(id, e, at, by, timing) { this.waiting.delete(id); e.total = at - e.at; e.by = by; if (timing) e.tex = timing.total_us / 1000; e.done() }
  edit(path, from, to, insert, tags) {
    const text = this.files.get(path); this.files.set(path, text.slice(0, from) + insert + text.slice(to)); const id = this.next++, a = enc.encode(text.slice(0, from)).length, b = a + enc.encode(text.slice(from, to)).length
    const e = { ...tags, at: this.now() }; const promise = new Promise((done) => (e.done = done)); this.records.push(e); this.waiting.set(id, e); this.converged = false
    this.post({ edit: id, path, from: a, to: b, text: insert }); return promise
  }
  async shownAll() { while (this.waiting.size) await sleep(5) }
  async settle(limit = 120_000) { const until = this.now() + limit; while (!this.converged && this.now() < until) await sleep(20) }
}
export async function bench(session, { doc, seed = 8, interval = 120, pause = 400, stations = 3, plan = { type: 3, math: 2, line: 3, shift: 1 }, preamble = MAIN[doc], report }) {
  const sites = SITES[doc], next = random(seed), pick = (list) => list[Math.floor(next() * list.length)]
  const shuffle = (list) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [list[i], list[j]] = [list[j], list[i]] } return list }
  const route = shuffle(Object.entries(sites).flatMap(([where, files]) => Array.from({ length: stations }, (_, i) => ({ where, path: files[i % files.length], preamble: i === 0 }))))
  const drawn = [], limited = (p) => Promise.race([p, sleep(120_000)]); let missed = 0, station = 0; const started = session.now()
  for (const { where, path, preamble: withPreamble } of route) {
    station++; await session.settle(); report?.(station, session)
    const jobs = shuffle(Object.entries(plan).flatMap(([kind, count]) => Array(count).fill(kind))); if (withPreamble) jobs.push("preamble")
    const text = () => session.files.get(path), centre = next(); let first = true
    for (const kind of jobs) {
      let offset = 0, page = null
      for (let attempt = 0; attempt < 8 && page === null; attempt++) {
        const found = places(text()), list = kind === "math" && found.math.length > 0 ? found.math : found.prose
        const near = list.filter((at) => Math.abs(at / text().length - centre * 0.94 - 0.03) < 0.03 + attempt * 0.05); if (near.length === 0) continue
        offset = pick(near); page = 0
      }
      if (page === null) { missed++; continue }
      await sleep(pause)
      const send = (file, at, remove, insert, extra) => { const p = session.edit(file, at, at + remove, insert, { kind, where, path, station, first, ...extra }); first = false; drawn.push(p); return p }
      const key = (...input) => { send(path, ...input); return sleep(interval) }
      if (kind === "type") {
        const word = pick([" measured", " slightly", " robust ex", " another w"]).slice(0, 9)
        for (let i = 0; i < word.length; i++) await key(offset + i, 0, word[i])
        for (let i = word.length - 1; i >= word.length - 4; i--) await key(offset + i, 1, "", { kind: "delete" })
      } else if (kind === "math") {
        const formula = "\\beta "; for (let i = 0; i < formula.length; i++) await key(offset + i, 0, formula[i])
        await key(offset, formula.length, "")
      } else if (kind === "line" || kind === "shift") {
        const at = endOfLine(text(), offset), insert = kind === "line" ? "\n\nThis new paragraph was typed while reading the page, and it has enough words to fill more than one line of the text.\n" : pick(["\n\n\\newpage\n\n", "\n\n\\section{A new section in the middle}\n\nWith one line of text.\n\n"])
        await limited(send(path, at, 0, insert, { kind: `${kind}-add` })); await sleep(pause); await limited(send(path, at, insert.length, "", { kind: `${kind}-remove` }))
      } else {
        const at = session.files.get(preamble).indexOf("\\begin{document}"), insert = "\\newcommand{\\stwo}{two}\n"
        await limited(send(preamble, at, 0, insert)); await sleep(pause); await limited(send(preamble, at, insert.length, ""))
      }
      await limited(session.shownAll())
    }
  }
  await limited(Promise.all(drawn)); return { ms: session.now() - started, missed }
}
const q = (list, p) => { const s = list.toSorted((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]) : null }
export const three = (list) => `${q(list, 0.5)} / ${q(list, 0.95)} / ${q(list, 1)}`
export function table(records) {
  const ok = records.filter((r) => r.total !== undefined), out = [], row = (name, list) => list.length && out.push(`${name.padEnd(16)} n=${String(list.length).padStart(3)}  live ${String(Math.round((100 * list.filter((r) => r.by === "live").length) / list.length)).padStart(3)}%  all ${three(list.map((r) => r.total)).padEnd(22)} live ${three(list.filter((r) => r.by === "live").map((r) => r.total))}`)
  row("all", ok); for (const k of [...new Set(ok.map((r) => r.kind))]) row(k, ok.filter((r) => r.kind === k)); for (const w of ["early", "middle", "late"]) row(w, ok.filter((r) => r.where === w)); row("first at a place", ok.filter((r) => r.first))
  out.push(`not shown: ${records.length - ok.length}; the core's part of an edit ${three(records.map((r) => r.took ?? 0))} ms`); return out.join("\n")
}
