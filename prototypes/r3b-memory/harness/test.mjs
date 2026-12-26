// One of the core's own test programs as WebAssembly in Node: node test.mjs <file.wasm> [args…]
import { traced } from "./trace.mjs"; import fs from "node:fs"; import path from "node:path"; import { spawnSync } from "node:child_process"; import { randomFillSync } from "node:crypto"
import { Store } from "./store.js"; import { underlay } from "./disk.mjs"; import { wasi, Exit } from "./wasi.js"; import { host } from "./host.js"; import create from "../web/host.mjs"
const [file, ...args] = process.argv.slice(2), here = import.meta.dirname, W = path.dirname(here), core = path.resolve(W, "../rtex-core")
const tmp = path.join(W, "tmp/t" + process.pid), fonts = path.join(W, "fontcache"), FC = "/var/lib/texmf/luatex-cache"
const store = new Store(), TOPS = ["/usr/share/texmf-dist", "/etc/texmf", "/var/lib/texmf", core + "/tex", core + "/crates", core + "/fixtures", core + "/docs", core + "/tests", "/usr/share/fonts"]
underlay(store, TOPS)
for (const n of ["wfmt", "cache"]) { const b = new Uint8Array(fs.readFileSync(`${W}/packs/${n}.bin`)); for (const [p, at, len] of JSON.parse(fs.readFileSync(`${W}/packs/${n}.json`))) store.put(p, b.slice(at, at + len)) }
// Fonts that an earlier test has prepared.
const known = new Map(), walk = (n, p, f) => { for (const [k, x] of n.kids) x.kids ? walk(x, p + "/" + k, f) : f(x, p + "/" + k) }
if (fs.existsSync(fonts)) for (const e of fs.readdirSync(fonts, { recursive: true, withFileTypes: true })) if (e.isFile() && !e.name.endsWith(".part")) { const p = path.join(e.parentPath, e.name); store.put(FC + p.slice(fonts.length), new Uint8Array(fs.readFileSync(p))) }
walk(store.find(FC), "", (f, p) => known.set(p, f.mtime))
for (const n of ["lualatex", "kpsewhich", "bibtex", "makeindex", "makeglossaries", "biber"]) if (n === "lualatex" || fs.existsSync("/usr/bin/" + n)) store.put("/usr/bin/" + n, new Uint8Array(1))
store.put("/usr/bin/luahbtex", new Uint8Array(1)); store.mkdir(tmp); store.mkdir("/home/user")
const cell = new Int32Array(new SharedArrayBuffer(4)), sleep = (ms) => { if (ms > 0) Atomics.wait(cell, 0, 0, ms) }
const all = (p) => { const m = new Map(), n = store.find(p); if (n) walk(n, p, (f, q) => m.set(q, f)); return m }
/** Runs a native program on a copy of the test's files, and takes back what it changed. */
const tools = (name, spec) => {
  if (!fs.existsSync("/usr/bin/" + name)) return null
  const inside = spec.cwd.startsWith(tmp), files = inside && name !== "kpsewhich" ? all(tmp) : new Map()
  if (inside) fs.mkdirSync(spec.cwd, { recursive: true })
  for (const [p, f] of files) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, store.bytes(f)) }
  const r = spawnSync("/usr/bin/" + name, spec.args, { cwd: inside ? spec.cwd : "/", env: { ...spec.env, PATH: "/usr/bin" }, maxBuffer: 1 << 28 })
  if (files.size) for (const e of fs.readdirSync(tmp, { recursive: true, withFileTypes: true })) if (e.isFile()) { const p = path.join(e.parentPath, e.name), b = fs.readFileSync(p), old = files.get(p); if (!old || Buffer.compare(b, store.bytes(old))) store.put(p, new Uint8Array(b)) }
  if (inside) fs.rmSync(tmp, { recursive: true, force: true })
  return { code: r.status ?? 1, out: new Uint8Array(r.stdout), err: new Uint8Array(r.stderr) }
}
const spawned = []; const DBG = process.env.DBG
const env = { PATH: "/usr/bin", HOME: "/home/user", LC_ALL: "C", TMPDIR: tmp, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("RTEX_") || k === "RUST_BACKTRACE")) }
const h = host({ create, module: new WebAssembly.Module(fs.readFileSync(W + "/web/host.wasm")), store, tops: ["/usr", "/etc", "/var", "/home/user", W + "/tmp", core], tools, sleep, onspawn: (k, name, spec) => { spawned.push([name, k]); if (process.env.SPEC) console.error(name, JSON.stringify(spec)) } })
const w = wasi(store, { args: [file, ...args], env, write: (fd, b) => fs.writeSync(fd, b), random: (b) => randomFillSync(b), sleep: (ms) => h.rest(ms) })
const inst = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(file)), { wasi_snapshot_preview1: traced(w.imports, +process.env.TRACE), rtex: h.imports }); w.use(inst.exports.memory); h.use(inst.exports.memory)
let code = 0; try { inst.exports._start() } catch (e) { if (e instanceof Exit) code = e.code; else { code = 101; console.error(e?.stack ?? e) } }
if (process.env.SHOW) for (const [n, k] of spawned) console.error(n, k.state, k.code, Math.round(k.made ?? 0), Math.round(k.busy ?? 0), k.live ? "live" : "", process.env.SHOW > 1 ? k.out : "")
walk(store.find(FC), "", (f, p) => { if (known.get(p) !== f.mtime && f.size) { const to = fonts + p, part = to + process.pid + ".part"; fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(part, store.bytes(f)); fs.renameSync(part, to) } })
process.exitCode = code
