import { Store } from "./store.js"; import { core, passes } from "./worker.js"; import create from "../web/host.mjs"
const init = await new Promise((r) => addEventListener("message", (e) => r(e.data), { once: true })), { role, port, doc } = init
const get = async (url) => (await fetch(url)).arrayBuffer(), wasm = async (url) => WebAssembly.compile(await get(url))
const norm = (s) => s.replace(/pass-\d+/g, "pass-N").replace(/src-body-\d+/g, "src-body-N")
const setup = async () => {
  const store = new Store(), files = []; let tools = {}
  for (const n of ["wfmt", "cache", "r3-" + doc]) {
    const list = await (await fetch(`/packs/${n}.json`)).json(), b = new Uint8Array(await get(`/packs/${n}.bin`)); if (list.tools) tools = list.tools
    for (const [p, at, len] of list.index ?? list) { const d = b.slice(at, at + len); if (p.startsWith("project:")) files.push([p.slice(8), d]); else store.put(p, d) }
  }
  for (const n of ["lualatex", "kpsewhich", "bibtex", "makeindex", "luahbtex"]) store.put("/usr/bin/" + n, new Uint8Array(1))
  for (const d of ["/w/project", "/w/build", "/tmp", "/home/user", "/etc/texmf"]) store.mkdir(d)
  const run = (name, spec) => {
    const r = tools[norm(JSON.stringify([name, spec.args]))]; if (!r) { side.post({ log: "not recorded: " + name + " " + spec.args }); return { code: 1, out: "", err: "" } }
    const pass = /pass-\d+/.exec(spec.args.join(" ") + spec.cwd)?.[0]
    for (const [p, data] of r.files) store.put(p.replace("pass-N", pass), Uint8Array.from(atob(data), (c) => c.charCodeAt(0)))
    return { code: r.code, out: r.out, err: "" }
  }
  return { store, create, module: await wasm("/web/host.wasm"), core: role === "core" && (await wasm("/web/core.o3.wasm")), tops: ["/usr", "/etc", "/var", "/home/user", "/w", "/rtex", "/tmp"], tools: run, files, sleep: (ms) => { const until = performance.now() + Math.min(ms, 5); while (performance.now() < until); } }
}
const { port1, port2 } = new MessageChannel(); let woken; port1.onmessage = () => woken()
const turn = () => new Promise((r) => { woken = r; port2.postMessage(0) })
const side = { setup, turn, post: (m, t) => postMessage(m, t), passes: (m, t) => port.postMessage(m, t), on(f) { onmessage = (e) => f(e.data); port.onmessage = (e) => f(e.data) } }
if (role === "passes") side.post = (m, t) => (m.done ? port : self).postMessage(m, t)
await (role === "core" ? core : passes)(side)
