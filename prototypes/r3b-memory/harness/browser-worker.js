import { Store } from "./store.js"; import { core, passes } from "./worker.js"; import { Scratch } from "./scratch.js"; import create from "../web/host.mjs"
const init = await new Promise((r) => addEventListener("message", (e) => r(e.data), { once: true })), { role, port, doc } = init; globalThis.flags = init.flags
const get = async (url) => (await fetch(url)).arrayBuffer(), wasm = async (url) => WebAssembly.compile(await get(url))
const norm = (s) => s.replace(/pass-\d+/g, "pass-N").replace(/src-body-\d+/g, "src-body-N")
const packs = ["wfmt", "cache", "r3-" + doc], disk = await navigator.storage.getDirectory()
const handle = async (name) => { const h = await (await disk.getFileHandle(name, { create: true })).createSyncAccessHandle(); h.truncate(0); return { read: (at, to) => h.read(to, { at }), write: (at, from) => h.write(from, { at }), close: () => h.close() } }
// Everything that the page downloaded goes to the browser's own files, so that both workers can read parts of it.
const fill = async () => { for (const n of packs) { const h = await handle(n), r = (await fetch(`/packs/${n}.bin`)).body.getReader(); let at = 0; for (;;) { const { done, value } = await r.read(); if (done) break; h.write(at, value); at += value.length } h.close() } postMessage({ ready: true }) }
const setup = async () => {
  const store = new Store(), files = new Map(), dirs = new Map([["/", new Set()]]), reader = new FileReaderSync(); let tools = {}
  const dir = (p) => { let d = dirs.get(p); if (!d) { dirs.set(p, (d = new Set())); const i = p.lastIndexOf("/"); dir(p.slice(0, i) || "/").add(p.slice(i + 1)) } return d }
  for (const n of packs) {
    const list = await (await fetch(`/packs/${n}.json`)).json(), file = await (await disk.getFileHandle(n)).getFile(); if (list.tools) tools = list.tools
    for (const [name, at, len] of list.index ?? list) { const p = name.replace(/^project:/, "/w/project/"), i = p.lastIndexOf("/"); dir(p.slice(0, i) || "/").add(p.slice(i + 1)); files.set(p, [len, (from = 0, to = len) => new Uint8Array(reader.readAsArrayBuffer(file.slice(at + from, at + to)))]) }
  }
  store.lower = (p, s) => { const f = files.get(p); if (f) { const n = s.lazy(f[0], f[1], p); n.mtime = 17e11; return n } if (!dirs.has(p)) return null; const d = s.dir(); d.lower = true; return d }
  store.lower.list = (p) => [...(dirs.get(p) ?? [])]; store.root.lower = true
  const scratch = new Scratch(await handle("spill-" + role)); store.spill = scratch.spill; side.scratch = () => [scratch.end, scratch.used].map((n) => Math.round(n / 1e6)); side.blocks = role === "passes" && (await handle("blocks")); { const { quota, usage } = await navigator.storage.estimate(); side.limit = Math.min(1.5e9, (quota - usage) / 2); side.post({ log: `${role}: may store ${Math.round(quota / 1e6)} MB, uses ${Math.round(usage / 1e6)}` }) } side.hash = await wasm("/web/hash.wasm"); side.env = {}
  for (const n of ["lualatex", "kpsewhich", "bibtex", "makeindex", "luahbtex"]) store.put("/usr/bin/" + n, new Uint8Array(1))
  for (const d of ["/w/project", "/w/build", "/tmp", "/home/user", "/etc/texmf"]) store.mkdir(d)
  const run = (name, spec) => {
    const r = tools[norm(JSON.stringify([name, spec.args]))]; if (!r) { side.post({ log: "not recorded: " + name + " " + spec.args }); return { code: 1, out: "", err: "" } }
    const pass = /pass-\d+/.exec(spec.args.join(" ") + spec.cwd)?.[0]
    for (const [p, data] of r.files) store.put(p.replace("pass-N", pass), Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
    return { code: r.code, out: r.out, err: "" }
  }
  return { store, create, module: await wasm("/web/host.wasm"), core: role === "core" && (await wasm("/web/core.o3.wasm")), tops: ["/usr", "/etc", "/var", "/home/user", "/w", "/rtex", "/tmp"], tools: run, sleep: (ms) => { const until = performance.now() + Math.min(ms, 5); while (performance.now() < until); } }
}
const { port1, port2 } = new MessageChannel(); let woken; port1.onmessage = () => woken()
const turn = () => new Promise((r) => { woken = r; port2.postMessage(0) })
addEventListener("unhandledrejection", (e) => postMessage({ log: role + ": " + (e.reason?.stack ?? e.reason) }))
const side = { setup, turn, post: (m, t) => postMessage(m, t), passes: (m, t) => port.postMessage(m, t), on(f) { onmessage = (e) => f(e.data); port.onmessage = (e) => f(e.data) } }
if (role === "passes") side.post = (m, t) => (m.done ? port : self).postMessage(m, t)
if (role === "fill") await fill(); else await (role === "core" ? core : passes)(side)
