// The full runs of a document in one engine, which goes on from a copy of itself that had not
// read the changed text yet.
import { Engine } from "./host.js"; import { Blocks } from "./blocks.js"
const now = () => performance.now(), KEEP = 14, dec = new TextDecoder("latin1")
const same = (a, b) => { if (a.length !== b.length) return false; const n = a.length & ~7; if ((a.byteOffset | b.byteOffset) & 7) { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true } const x = new BigUint64Array(a.buffer, a.byteOffset, n >> 3), y = new BigUint64Array(b.buffer, b.byteOffset, n >> 3); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false; for (let i = n; i < a.length; i++) if (a[i] !== b[i]) return false; return true }
/** Where two texts begin to differ. */
const differ = (a, b) => { const n = Math.min(a.length, b.length); let i = 0; while (i < n && a[i] === b[i]) i++; return i === a.length && i === b.length ? Infinity : i }
// What rtex's search for definitions sees of a file.
const defs = (b) => (dec.decode(b).match(/\\(\w*(command|Command|def|let|glossaryentry|acronym|abbreviation|glsentries)|setlength|input|include|subfile)\b[^\n]{0,120}/g) ?? []).join("\n")
class Alias extends Map { v = 0; set(k, x) { if (this.get(k) !== x) this.v++; return super.set(k, x) } delete(k) { this.v++; return super.delete(k) } clear() { this.v++; super.clear() } }
export class Book {
  shots = []; key = null; e = null; run = null; log = []
  constructor(opts) { this.opts = opts; this.store = opts.store; this.blocks = new Blocks(opts.blocks, opts.hash); this.blocks.limit = opts.limit ?? Infinity; this.alias = new Alias() }
  request(id, spec, dir) {
    const names = new Map(), plain = (s) => s.replace(/\b(pass|src-body)-(\d+)\b/g, (all, n) => (names.set(n + "-N", all), n + "-N"))
    const args = ["-progname=lualatex", "-fmt=lualatex", ...spec.args.map(plain)], cwd = plain(spec.cwd), env = Object.fromEntries(Object.entries({ RTEX_HOST: "1", ...this.opts.env, ...spec.env }).map(([k, v]) => [k, plain(v)]))
    return { id, dir, args, cwd, env, names, key: JSON.stringify([args, cwd, env]), state: "new", busy: 0, longest: 0, out: "", code: -1, released: 0, latest: Infinity }
  }
  boot(r) {
    if (this.key !== r.key || !this.e) {
      for (const s of this.shots) this.blocks.drop(s.memory); if (this.first) this.blocks.drop(this.first.memory); this.shots = []; this.key = r.key; this.alias.clear(); for (const [k, v] of r.names) this.alias.set(k, v)
      const e = (this.e = new Engine({ ...this.opts, alias: this.alias, onmissing: (p) => { if (!this.writing && p.startsWith("/w/")) this.now?.missing.add(p) } }, r)), { FS } = e.M, { open } = FS, book = this; this.now = null
      FS.open = (path, flags, ...rest) => {
        if (path === "/dev/rtex-scan-on") { book.scan = true; } if (path === "/dev/rtex-scan-off") book.scan = false
        const mode = typeof flags === "string" ? FS_FLAGS(flags) : flags, writes = mode & 3, before = !writes && open(path, flags, ...rest)
        if (writes) { book.writing = true; let f; try { f = open(path, flags, ...rest) } finally { book.writing = false } if (f.path?.startsWith("/w/")) book.now.written.set(f.path, f.node); return f }
        const s = before.node?.s; if (s && !s.kids && before.path.startsWith("/w/") && !book.now.written.has(before.path)) { s.blob.fixed = Math.max(s.blob.fixed, s.size); before.entry = { blob: s.blob, size: s.size, scan: book.scan, pos: 0 }; const l = book.now.reads.get(before.path) ?? []; l.push(before.entry); book.now.reads.set(before.path, l) }
        return before
      }
      e.end = function (code) { this.state = "ended"; this.code = code }
      this.blocks.use(e.M.wasmMemory); this.blocks.prev = null; this.now = { reads: new Map(), written: new Map(), missing: new Set() }; this.first = this.copy(true)
    } else this.back(this.first, r)
    this.scan = false
  }
  /** A copy of the engine, which must not be inside of a call. */
  copy(must) {
    const { M } = this.e, { reads, written, missing } = this.now, memory = this.blocks.save(M._sbrk(0), must); if (!memory) return null
    for (const n of written.values()) n.s.blob.fixed = Math.max(n.s.blob.fixed, n.s.size)
    const streams = M.FS.streams.filter((s) => s && s.fd > 2 && s.path).map((s) => ({ fd: s.fd, path: s.path, flags: s.flags, position: s.position, entry: s.entry && reads.get(s.path)?.indexOf(s.entry) }))
    return { memory, stack: M.stackSave(), streams, out: this.e.out, missing: new Set(missing), reads: new Map([...reads].map(([p, l]) => [p, l.map((e) => ({ ...e }))])), written: new Map([...written].map(([p, n]) => [p, { blob: n.s.blob, size: n.s.size }])) }
  }
  back(s, r) {
    const { M } = this.e, { FS } = M, before = M._sbrk(0); this.alias.clear(); for (const [k, v] of r.names) this.alias.set(k, v)
    for (const f of [...FS.streams]) if (f && f.fd > 2) FS.closeStream(f.fd)
    if (s.memory.bytes > before) M._sbrk(s.memory.bytes - before)
    this.blocks.load(s.memory, before); M.stackRestore(s.stack); this.e.out = s.out; this.scan = false
    const reads = new Map([...s.reads].map(([p, l]) => { const n = this.at(p); if (n) n.blob.fixed = Math.max(n.blob.fixed, n.size); return [p, l.map((e) => ({ ...e, ...(n && !s.written.has(p) ? { blob: n.blob, size: n.size } : {}) }))] })), written = new Map(); this.now = { reads, written, missing: new Set(s.missing) }
    for (const [p, { blob, size }] of s.written) { this.store.put(this.real(p), this.part(blob, size).slice()); written.set(p, FS.lookupPath(p).node) }
    // The earlier copies need the same bytes: they share the new file, so the old one can go.
    for (const o of this.shots) for (const [p, f] of o.written) { const n = written.get(p); if (n && f.blob === s.written.get(p).blob && f.size <= n.s.size) { f.blob = n.s.blob; n.s.blob.fixed = Math.max(n.s.blob.fixed, f.size) } }
    for (const { fd, path, flags, position, entry } of s.streams) { const { node } = FS.lookupPath(path), f = FS.createStream({ node, path, id: node.id, flags, mode: node.mode, seekable: true, position, stream_ops: node.stream_ops, node_ops: node.node_ops, ungotten: [], error: false }, fd); if (entry >= 0) f.entry = reads.get(path)[entry] }
  }
  /** What a file had when it was that long. Of an empty one nothing was kept. */
  part(blob, size) { return size ? this.store.bytesOf(blob).subarray(0, size) : new Uint8Array(0) }
  real(p) { return p.split("/").map((s) => this.alias.get(s) ?? s).join("/") }
  at(p) { return this.store.find(this.real(p)) }
  /** Whether an engine that has read this would have read the same now. Notes where the first change is. */
  fits(s) {
    for (const p of s.missing) if (this.at(p)) return this.no(p)
    for (const [p, list] of s.reads) {
      const n = this.at(p); if (!n) return this.no(p)
      for (const e of list) {
        if (e.blob === n.blob && e.size === n.size) continue
        const was = this.part(e.blob, e.size), is = this.store.bytes(n)
        if (e.scan) { if (!same(was, is) && defs(was) !== defs(is)) return this.no(p, "definitions"); continue }
        const d = differ(was, is); if (d === Infinity) { e.blob = n.blob; n.blob.fixed = Math.max(n.blob.fixed, n.size); continue } if (e.pos > d || e.pos >= e.size) return this.no(p, d)
      }
    }
    return true
  }
  no(...why) { this.why = why; return false }
  /** What of the sources has changed since the last whole run, as [path, offset]. */
  changes(old) { const c = []; for (const [p, list] of old ?? []) { const n = this.at(p); if (!n || !p.includes("/src-body-N/")) continue; const e = list.at(-1), d = differ(this.part(e.blob, e.size), this.store.bytes(n)); if (d !== Infinity) c.push([p, d]) } return c }
  names(dir) { const n = this.store.find(dir); return n?.kids ? this.store.names(n, dir).sort().join() : "" }
  /** Runs a request for `slice` ms. Before its release it only gets the engine ready. */
  go(r, slice) {
    const t = now()
    try {
      if (r.state === "new") {
        this.run = r; for (const [k, v] of r.names) this.alias.set(k, v); this.alias.forEach((v, k) => r.names.has(k) || this.alias.delete(k))
        r.list = this.names(this.real(r.cwd)); if (this.key === r.key && this.list !== r.list) { for (const s of this.shots) this.blocks.drop(s.memory); this.shots = [] }
        const ready = this.key === r.key && this.shots.length && this.fits(this.shots[0])
        if (!r.released && ready) { r.state = "ready"; this.run = null; return }
        if (r.released && ready) {
          let k = this.shots.length - 1; while (k > 0 && !this.fits(this.shots[k])) k--
          r.why = k === this.shots.length - 1 ? null : this.why; r.near = this.changes(this.last); for (const s of this.shots.splice(k + 1)) this.blocks.drop(s.memory)
          this.back(this.shots[k], r); r.from = k; r.of = this.count; r.since = this.shots[k].at; r.restored = now() - t; r.state = "paused"
        } else { for (const s of this.shots) this.blocks.drop(s.memory); this.shots = []; this.boot(r); r.from = -1; this.list = r.list; r.since = 0; this.step(r, slice, true); return }
      }
      if (r.state === "waits") { r.state = "paused"; r.since = 0 }
      this.step(r, slice, false)
    } finally { const took = now() - t; r.busy += took; r.longest = Math.max(r.longest, took) }
  }
  step(r, slice, first) {
    const { e } = this, t = now(); e.state = first ? "new" : "paused"; e.latest = r.latest; e.args = r.args
    e.run(slice)
    r.since += now() - t
    if (e.state === "ended") { r.state = "ended"; r.code = e.code; r.out = e.out; this.run = null; this.last = this.now.reads; this.count = this.shots.length; if (e.code === 134) this.key = null; return }
    if (e.state === "waits") { if (!this.shots.length) this.shoot(r); r.state = r.released ? "paused" : "waits"; return }
    r.state = "paused"
    if (!this.shots.length) return
    const near = r.near?.some(([p, d]) => e.M.FS.streams.some((s) => s?.path === p && s.entry && s.entry.pos <= d && s.entry.pos > d - 8192))
    if (this.shots.length && (near || r.since - Math.max(this.shots.at(-1).at, r.tried ?? 0) > this.every)) { if (near) r.near = null; this.shoot(r) }
  }
  every = 1500;
  /** Every blob that a copy, this run or the last one may still read. */
  *blobs() {
    const { M } = this.e; for (const s of [this.first, ...this.shots]) if (s) { for (const l of s.reads.values()) for (const e of l) yield e.blob; for (const f of s.written.values()) yield f.blob }
    for (const l of [...this.now.reads.values(), ...(this.last?.values() ?? [])]) for (const e of l) yield e.blob
    for (const n of this.now.written.values()) yield n.s.blob; for (const s of M.FS.streams) if (s?.node?.s?.blob) yield s.node.s.blob
  }
  shoot(r) { if (this.shots.length && globalThis.flags?.includes("nosnap")) { r.tried = r.since; return }
    const t = now(); let s; while (!(s = this.copy(!this.shots.length))) { this.skipped = (this.skipped ?? 0) + 1; if (this.shots.length < 3) { r.tried = r.since; return } this.thin() }
    s.at = r.since; this.shots.push(s); this.log.push([Math.round(now() - t), Math.round(s.memory.made / 1e6), Math.round(s.memory.bytes / 1e6)]); if (this.shots.length > KEEP) this.thin()
  }
  /** One copy less: the one goes that has the closest neighbours. */
  thin() { let best = 1, gap = Infinity; for (let i = 1; i < this.shots.length - 1; i++) { const g = this.shots[i + 1].at - this.shots[i - 1].at; if (g < gap) { gap = g; best = i } } this.blocks.drop(this.shots.splice(best, 1)[0].memory) }
  /** For tests: runs the same again from the start of the document and tells which files differ. */
  check(r, files) {
    const old = new Map([...files()].map(([p, f]) => [p, this.store.bytes(f).slice()])), q = { ...r, state: "paused", since: 0 }, { shots, last, count } = this, t = now()
    // What the run read of the run before, which it has replaced since.
    for (const [p, l] of this.now.reads) if (p.includes("/pass-N/")) this.store.put(this.real(p), this.part(l[0].blob, l[0].size).slice())
    this.shots = []; this.run = q; this.back(shots[0], q); while (q.state !== "ended") this.step(q, 1e9, false); this.shots = shots; this.last = last; this.count = count; this.run = null
    const bad = []; for (const [p, f] of files()) { const d = old.has(p) ? differ(old.get(p), this.store.bytes(f)) : -1; if (d !== Infinity) bad.push([p, d, old.has(p) && dec.decode(old.get(p).subarray(Math.max(0, d - 60), d + 60)), dec.decode(this.store.bytes(f).subarray(Math.max(0, d - 60), d + 60))]) }
    return { whole: Math.round(now() - t), files: old.size, bad }
  }
  drop(r) { if (this.run === r) this.run = null; r.state = "ended"; r.code = -2 }
}
const FS_FLAGS = (s) => ({ r: 0, "r+": 2, w: 577, "w+": 578, a: 1025, "a+": 1026 })[s] ?? 0
