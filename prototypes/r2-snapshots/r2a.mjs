// Preamble snapshot: node r2a.mjs <count>
import fs from "node:fs"; import path from "node:path"; import { createHash } from "node:crypto"; import { open } from "./snap.js"
const R = path.resolve(import.meta.dirname, ".."), n = +process.argv[2]
const create = (await import(`${R}/web/snap.mjs`)).default, module = await WebAssembly.compile(fs.readFileSync(`${R}/web/snap.wasm`))
const load = (n) => ({ index: JSON.parse(fs.readFileSync(`${R}/packs/${n}.json`)), bytes: new Uint8Array(fs.readFileSync(`${R}/packs/${n}.bin`)) })
const packs = ["small", "wfmt", "cache"].map(load), args = ["--no-shell-escape", "--interaction=batchmode", "-progname=lualatex", "-fmt=lualatex", "small"]
const ms = (f) => { const t = performance.now(), v = f(); return [+(performance.now() - t).toFixed(1), v] }
const hash = (e) => { const p = e.FS.readFile("/doc/small.pdf"); return createHash("sha256").update(p).update(e.FS.readFile("/doc/small.aux")).digest("hex").slice(0, 12) + " " + p.length }
const e = await open(create, { module, packs })
const [start, waits] = ms(() => e.start(args)); if (!waits) { console.log("did not wait", e.out.slice(-800)); process.exit(1) }
const [plain, again] = ms(() => e.goOn()); const first = hash(e)
console.log({ start, plain, again, first, luc: [...e.written].filter((f) => f.endsWith(".luc")).length })
const f = await open(create, { module, packs }); const [s2] = ms(() => f.start(args))
const [take, s] = ms(() => f.snapshot())
const restores = [], runs = [], hashes = new Map()
for (let i = 0; i < n; i++) { if (i) restores.push(ms(() => f.restore(s))[0]); runs.push(ms(() => f.goOn())[0]); const h = hash(f); hashes.set(h, (hashes.get(h) ?? 0) + 1) }
const q = (a, p) => a.toSorted((x, y) => x - y)[Math.floor((a.length - 1) * p)]
console.log({ secondStart: s2, take, snapshotMB: Math.round(s.memory.length / 1048576), files: s.files.size, streams: s.streams.length, restore: [q(restores, 0.5), q(restores, 0.95), q(restores, 1)], run: [q(runs, 0.5), q(runs, 1)], heapMB: Math.round(f.M.HEAPU8.length / 1048576) })
console.log([...hashes], "same as without:", hashes.size === 1 && hashes.has(first))
// Into another engine, that never ran.
const g = await open(create, { module, packs }); const [other] = ms(() => g.restore(s)); g.goOn(); console.log({ other, same: hash(g) === first }); process.exit(0)
