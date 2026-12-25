// The preamble snapshot in a worker: posts times and the hashes of all PDFs.
import create from "/web/snap.mjs"; import { open } from "/h/snap.js"
const ms = (f) => { const t = performance.now(), v = f(); return [performance.now() - t, v] }
const q = (a, p) => Math.round(a.toSorted((x, y) => x - y)[Math.floor((a.length - 1) * p)] * 10) / 10
onmessage = async ({ data: { n } }) => {
  try {
    const module = await WebAssembly.compile(await (await fetch("/web/snap.wasm")).arrayBuffer())
    const load = async (n) => ({ index: await (await fetch(`/packs/${n}.json`)).json(), bytes: new Uint8Array(await (await fetch(`/packs/${n}.bin`)).arrayBuffer()) })
    const packs = await Promise.all(["small", "wfmt", "cache"].map(load)), args = ["--no-shell-escape", "--interaction=batchmode", "-progname=lualatex", "-fmt=lualatex", "small"]
    const hash = async (e) => { const h = await crypto.subtle.digest("SHA-256", e.FS.readFile("/doc/small.pdf")); return [...new Uint8Array(h)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("") }
    const e = await open(create, { module, packs }); const [start, waits] = ms(() => e.start(args)); if (!waits) throw new Error("did not wait")
    const [plain] = ms(() => e.goOn()), first = await hash(e)
    const f = await open(create, { module, packs }); f.start(args)
    const takes = []; let s; for (let i = 0; i < 5; i++) { const [t, v] = ms(() => f.snapshot()); takes.push(t); s = v }
    const restores = [], runs = [], hashes = {}
    for (let i = 0; i < n; i++) { if (i) restores.push(ms(() => f.restore(s))[0]); runs.push(ms(() => f.goOn())[0]); const h = await hash(f); hashes[h] = (hashes[h] ?? 0) + 1 }
    const t0 = performance.now(), g = await open(create, { module, packs }), made = performance.now() - t0; const [other] = ms(() => g.restore(s)); g.goOn()
    postMessage({ start: Math.round(start), plain: Math.round(plain), take: q(takes, 0.5), restore: [q(restores, 0.5), q(restores, 0.95), q(restores, 1)], run: [q(runs, 0.5), q(runs, 1)], first, hashes, newEngine: Math.round(made), intoNew: Math.round(other), sameInNew: (await hash(g)) === first })
  } catch (e) { postMessage({ error: String(e?.stack ?? e) }) }
}
