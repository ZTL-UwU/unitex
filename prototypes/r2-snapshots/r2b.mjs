// Checkpoints between pages: node r2b.mjs <doc> <main> <every> <file to edit> <old> <new>
import fs from "node:fs"; import path from "node:path"; import { createHash } from "node:crypto"; import { open } from "./snap.js"
const R = path.resolve(import.meta.dirname, ".."), [doc, main, every, edited, old, next] = process.argv.slice(2)
const create = (await import(`${R}/web/snap.mjs`)).default, module = await WebAssembly.compile(fs.readFileSync(`${R}/web/snap.wasm`))
const load = (n) => ({ index: JSON.parse(fs.readFileSync(`${R}/packs/${n}.json`)), bytes: new Uint8Array(fs.readFileSync(`${R}/packs/${n}.bin`)) })
const packs = [doc, "wfmt", "cache"].map(load)
const hook = `\\AddToHook{shipout/after}{\\directlua{tex.host_wait()}}\\input{${main}}`
const args = (text) => ["--no-shell-escape", "--interaction=batchmode", "-progname=lualatex", "-fmt=lualatex", `-jobname=${main}`, text]
const ms = (f) => { const t = performance.now(), v = f(); return [Math.round(performance.now() - t), v] }
const hash = (e) => createHash("sha256").update(e.FS.readFile(`/doc/${main}.pdf`)).update(e.FS.readFile(`/doc/${main}.aux`)).digest("hex").slice(0, 12)
const finish = (e) => { while (e.goOn()); }
const plain = await open(create, { module, packs }); const [whole] = ms(() => plain.start(args(main))); const wanted = hash(plain)
const e = await open(create, { module, packs }); const shots = []; let page = 0, took = 0, last = null, blocks = []
const t0 = performance.now(); let waits = e.start(args(hook)); const first = Math.round(performance.now() - t0)
while (waits) { page++
  if (page % +every === 1) { const [t, s] = ms(() => e.snapshot()); took += t; s.page = page
    if (last) { let n = 0; const a = new BigUint64Array(last.memory.buffer, 0, last.memory.length >> 3), b = new BigUint64Array(s.memory.buffer, 0, s.memory.length >> 3)
      for (let i = 0; i < b.length; i += 512) { for (let j = i; j < i + 512 && j < b.length; j++) if (a[j] !== b[j]) { n++; break } } s.changedMB = +(n / 256).toFixed(1) }
    last = s; shots.push(s) }
  waits = e.goOn() }
const total = Math.round(performance.now() - t0)
console.log(JSON.stringify({ doc, pages: page, whole, untilFirstPage: first, withWaits: total, snapshots: shots.length, eachMs: Math.round(took / shots.length), sizeMB: shots.map((s) => Math.round(s.memory.length / 1048576)).filter((_, i) => i % 3 === 0), changedMB: shots.map((s) => s.changedMB), same: hash(e) === wanted }))
for (const s of [shots[0], shots[Math.floor(shots.length / 2)], shots.at(-1)]) { const [r] = ms(() => e.restore(s)); const [t] = ms(() => finish(e)); console.log(JSON.stringify({ from: s.page, restore: r, rest: t, same: hash(e) === wanted })) }
if (edited) {
  const text = Buffer.from(plain.FS.readFile("/doc/" + edited)).toString("latin1"), at = text.lastIndexOf(old); if (at < 0) throw new Error("not found")
  const data = Buffer.from(text.slice(0, at) + next + text.slice(at + old.length), "latin1")
  const w = await open(create, { module, packs }); w.put("/doc/" + edited, new Uint8Array(data)); const [t] = ms(() => w.start(args(main))); const want = hash(w)
  // The last checkpoint at which the engine had not read as far as the edit.
  const s = shots.findLast((s) => { const f = s.streams.find((x) => x.path === "/doc/" + edited); return f ? f.position <= at : !s.opened.has("/doc/" + edited) })
  const [r] = ms(() => { e.restore(s); e.put("/doc/" + edited, new Uint8Array(data)); e.sync() }); const [t2] = ms(() => finish(e))
  console.log(JSON.stringify({ edit: edited, whole: t, editAt: at, pdfPages: page, from: s.page, restore: r, rest: t2, same: hash(e) === want, differs: want !== wanted }))
}
process.exit(0)
