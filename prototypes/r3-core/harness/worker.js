// The two workers of a session: "core" has the core and the live engine, "passes" the full runs.
// Node and browsers differ only in `side`: { post(message, transfer), setup() → {...} }.
import { now } from "./store.js"; import { Engine, host } from "./host.js"; import { wasi } from "./wasi.js"
const ROOT = "/w", walk = (store, n, p, f) => { for (const [k, x] of n.kids) x.kids ? walk(store, x, p + "/" + k, f) : f(x, p + "/" + k) }
const tree = (store, at) => { const m = new Map(), n = store.find(at); if (n) walk(store, n, at, (f, p) => m.set(p, f)); return m }
const pack = (store, list) => list.map(([p, f]) => [p, store.bytes(f).slice(), f.mtime])
const unpack = (store, files) => { for (const [p, data, mtime] of files) store.put(p, data).mtime = mtime }
const buffers = (files) => files.map(([, d]) => d.buffer)

export async function passes(side) {
  const { store, create, module, tops } = await side.setup(), kids = new Map(), queue = []; let busy = false
  const files = ({ files, gone }) => { unpack(store, files); for (const p of gone) if (store.find(p)) store.remove(...store.parent(p)) }
  const go = async () => {
    if (busy) return; busy = true
    // The pass that a layout waits for goes before the one that only gets ready.
    for (;;) {
      const e = [...kids.values()].filter((e) => e.canRun).sort((a, b) => b.released - a.released)[0]; if (!e) break
      const t = now(); e.go(20); e.longest = Math.max(e.longest ?? 0, now() - t)
      if (e.state === "ended") { kids.delete(e.id); const dir = tree(store, e.dir), changed = pack(store, [...dir].filter(([p, f]) => e.had.get(p) !== f.mtime)); side.post({ done: e.id, code: e.code, out: e.out, files: changed, busy: e.busy, longest: e.longest }, buffers(changed)) }
      await side.turn()
    }
    busy = false
  }
  side.on((m) => {
    if (m.spawn) { files(m); const { spec, id } = m, dir = spec.args.find((a) => a.startsWith("--output-directory="))?.slice(19) ?? spec.cwd; store.mkdir(dir); store.mkdir(spec.cwd)
      const e = new Engine({ create, module, store, tops }, { ...spec, args: ["-progname=lualatex", "-fmt=lualatex", ...spec.args], env: { RTEX_HOST: "1", ...spec.env } }); Object.assign(e, { id, dir, released: /rtex-bg/.test(spec.args.at(-1)) ? 0 : 1, had: new Map([...tree(store, dir)].map(([p, f]) => [p, f.mtime])) }); kids.set(id, e) }
    if (m.go) { files(m); const e = kids.get(m.go); if (e) { e.asked.push(new Uint8Array(1)); e.released = 1 } }
    if (m.limit) { const e = kids.get(m.limit); if (e) e.latest = now() + m.ms }
    if (m.kill) { const e = kids.get(m.kill); if (e) { e.end(-2); kids.delete(m.kill) } }
    if (m.stats) side.post({ stats: { heaps: [...kids.values()].map((e) => e.M.HEAPU8.length), ...side.stats?.(store) } })
    void go()
  })
  side.post({ ready: true })
}

export async function core(side) {
  const { store, create, module, tops, core: coreModule, tools, sleep, files: project } = await side.setup()
  const enc = new TextEncoder(), dec = new TextDecoder(), sent = new Map(), times = { sync: 0, install: 0, spawnLive: [] }
  /** What the other worker does not have yet. */
  const news = () => {
    const t = now(), all = tree(store, ROOT), files = [], gone = []
    for (const [p, f] of all) if (sent.get(p) !== f.mtime) { files.push([p, f]); sent.set(p, f.mtime) }
    for (const p of sent.keys()) if (!all.has(p)) { gone.push(p); sent.delete(p) }
    const packed = pack(store, files); times.sync += now() - t; return { files: packed, gone }
  }
  const send = (m) => { const n = news(); side.passes({ ...m, ...n }, buffers(n.files)) }
  const h = host({ create, module, store, tops, tools, sleep, passes: { spawn: (id, spec) => send({ spawn: true, id, spec }), go: (id) => send({ go: id }), limit: (id, ms) => side.passes({ limit: id, ms }), kill: (id) => side.passes({ kill: id }) },
    onspawn: (k, name, spec) => { if (k instanceof Engine) k.born = now() } })
  const env = { PATH: "/usr/bin", HOME: "/home/user", LC_ALL: "C", TMPDIR: "/tmp", RTEX_TEXDIR: "/rtex/tex", RUST_BACKTRACE: "1" }
  let text = ""; const w = wasi(store, { args: ["rtex"], env, write: (_fd, b) => { text += dec.decode(b); if (text.includes("\n")) { side.post({ log: text }); text = "" } }, random: (b) => crypto.getRandomValues(b), sleep })
  const { exports: x } = new WebAssembly.Instance(coreModule, { wasi_snapshot_preview1: w.imports, rtex: h.imports }); w.use(x.memory); h.use(x.memory); x._initialize?.()
  const u8 = (p, n) => new Uint8Array(x.memory.buffer, p, n), str = (p) => { let e = p; const m = new Uint8Array(x.memory.buffer); while (m[e]) e++; return dec.decode(m.slice(p, e)) }
  const give = (s, f) => { const b = enc.encode(s + "\0"), p = x.rtex_alloc(b.length); u8(p, b.length).set(b); try { return f(p) } finally { x.rtex_dealloc(p, b.length) } }
  let session = 0
  const poll = () => {
    for (;;) {
      const t = now(), e = x.rtex_session_poll(session, 0), took = now() - t
      if (took > 30) side.post({ slow: took, at: now(), kind: e ? x.rtex_event_kind(e) : 0 })
      if (!e) return
      const json = str(x.rtex_event_json(e)), kind = x.rtex_event_kind(e), dls = [], len = x.rtex_alloc(4)
      for (let i = 0, n = x.rtex_event_dl_count(e); i < n; i++) { const p = x.rtex_event_dl(e, i, len), n = new DataView(x.memory.buffer).getUint32(len, true); dls.push(u8(p, n).slice()) }
      x.rtex_dealloc(len, 4); x.rtex_event_free(e)
      side.post({ event: json, kind, dls, at: now(), took }, dls.map((d) => d.buffer))
    }
  }
  side.on((m) => {
    if (m.open) { for (const [p, d] of project) store.put(ROOT + "/project/" + p, d); const err = x.rtex_alloc(4); session = give(JSON.stringify({ project_root: ROOT + "/project", build_dir: ROOT + "/build", ...m.open }), (p) => x.rtex_session_open(p, err)); if (!session) side.post({ log: "open failed: " + str(new DataView(x.memory.buffer).getUint32(err, true)) }) }
    if (m.edit) { const t = now(), r = give(m.path, (p) => give(m.text, (q) => x.rtex_session_apply_edit(session, p, m.from, m.to, q))), took = now() - t; side.post({ edited: m.edit, result: str(r), took }); x.rtex_string_free(r) }
    if (m.done) { const t = now(), k = h.kids.get(m.done); unpack(store, m.files); for (const [p, , mtime] of m.files) sent.set(p, mtime); if (k && k.state !== "ended") { k.state = "ended"; k.code = m.code; k.out = m.out } times.install += now() - t; side.post({ pass: m.busy, longest: m.longest, code: m.code, bytes: m.files.reduce((a, f) => a + f[1].length, 0) }) }
    if (m.stats) side.post({ stats: { core: x.memory.buffer.byteLength, heaps: [...h.kids.values()].filter((e) => e instanceof Engine && e.M).map((e) => e.M.HEAPU8.length), live: [...h.kids.values()].filter((e) => e instanceof Engine).map((e) => [Math.round(e.made), Math.round(e.busy), e.state]), ...times, ...side.stats?.(store) } })
    if (session) poll()
  })
  setInterval(() => session && poll(), 10)
  side.post({ ready: true })
}
