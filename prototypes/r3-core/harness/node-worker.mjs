import { parentPort, workerData } from "node:worker_threads"; import fs from "node:fs"; import path from "node:path"; import { spawnSync } from "node:child_process"
import { Store } from "./store.js"; import { underlay } from "./disk.mjs"; import { core, passes } from "./worker.js"; import create from "../web/host.mjs"
const { role, port, doc, record } = workerData, W = path.dirname(import.meta.dirname), FC = "/var/lib/texmf/luatex-cache", fonts = W + "/fontcache"
const TOPS = ["/usr/share/texmf-dist", "/etc/texmf", "/var/lib/texmf"], read = (p) => new Uint8Array(fs.readFileSync(p))
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
const cell = new Int32Array(new SharedArrayBuffer(4)), sleep = (ms) => Atomics.wait(cell, 0, 0, ms), records = {}
const setup = () => {
  const store = new Store(); underlay(store, TOPS)
  for (const n of ["wfmt", "cache"]) { const b = read(`${W}/packs/${n}.bin`); for (const [p, at, len] of JSON.parse(fs.readFileSync(`${W}/packs/${n}.json`))) store.put(p, b.slice(at, at + len)) }
  if (fs.existsSync(fonts)) for (const p of files(fonts)) if (!p.endsWith(".part")) store.put(FC + p.slice(fonts.length), read(p))
  const tex = path.resolve(W, "../rtex-core/tex"); for (const p of files(tex)) store.put("/rtex/tex" + p.slice(tex.length), read(p))
  for (const n of ["lualatex", "kpsewhich", "bibtex", "makeindex", "luahbtex"]) store.put("/usr/bin/" + n, new Uint8Array(1))
  for (const d of ["/w/project", "/w/build", "/tmp", "/home/user"]) store.mkdir(d)
  const norm = (s) => s.replace(/pass-\d+/g, "pass-N").replace(/src-body-\d+/g, "src-body-N")
  const tools = (name, spec) => {
    const tmp = `${W}/tmp/b${process.pid}`, all = []; const real = (s) => s.replaceAll("/w/", tmp + "/w/")
    if (name !== "kpsewhich") { const walk = (n, p) => { for (const [k, x] of n.kids) x.kids ? walk(x, p + "/" + k) : all.push([p + "/" + k, x]) }; walk(store.find("/w"), "/w") }
    for (const [p, f] of all) { fs.mkdirSync(path.dirname(tmp + p), { recursive: true }); fs.writeFileSync(tmp + p, store.bytes(f)) }
    const r = spawnSync("/usr/bin/" + name, spec.args.map(real), { cwd: all.length ? tmp + spec.cwd : "/", env: { ...Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [k, real(v)])), PATH: "/usr/bin" } }), old = new Map(all), made = []
    for (const [p] of all.length ? files(tmp + "/w").map((p) => [p.slice(tmp.length)]) : []) { const b = read(tmp + p); if (!old.has(p) || Buffer.compare(b, store.bytes(old.get(p)))) { store.put(p, b); made.push([norm(p), Buffer.from(b).toString("base64")]) } }
    fs.rmSync(tmp, { recursive: true, force: true })
    records[norm(JSON.stringify([name, spec.args]))] = { code: r.status, out: String(r.stdout), files: made }
    return { code: r.status ?? 1, out: new Uint8Array(r.stdout), err: new Uint8Array(r.stderr) }
  }
  const dir = `${W}/docs/${doc}`, skip = /\.(aux|log|toc|out|idx|ind|ilg|blg|lof|lot|synctex\.gz)$|^\.git|^labs\/|\.svg$/
  const project = files(dir).map((p) => [p.slice(dir.length + 1), p]).filter(([n]) => !skip.test(n) && !workerData.skip.includes(n)).map(([n, p]) => [n, read(p)])
  side.stats = (s) => ({ seen: record ? [...s.lower.seen] : undefined, records: record ? records : undefined, fonts: undefined })
  side.save = () => { const walk = (n, p) => { for (const [k, x] of n.kids) { if (x.kids) walk(x, p + "/" + k); else { const to = fonts + p + "/" + k; if (!fs.existsSync(to) && x.size) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, store.bytes(x)) } } } }; walk(store.find(FC), "") }
  return { store, create, module: new WebAssembly.Module(read(W + "/web/host.wasm")), core: role === "core" && new WebAssembly.Module(read(W + "/web/core.o3.wasm")), tops: ["/usr", "/etc", "/var", "/home/user", "/w", "/rtex", "/tmp"], tools, sleep, files: project }
}
const turn = () => new Promise((r) => setImmediate(r))
const side = { setup, turn, post: (m, t) => parentPort.postMessage(m, t), passes: (m, t) => port.postMessage(m, t), on(f) { const g = (m) => { if (m.save) return side.save(); f(m) }; parentPort.on("message", g); port.on("message", g) } }
if (role === "passes") side.post = (m, t) => (m.done ? port : parentPort).postMessage(m, t)
await (role === "core" ? core : passes)(side)
