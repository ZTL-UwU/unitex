// node run.mjs <pack,pack> <outdir> <keep,keep> <args...>
import fs from "node:fs"; import path from "node:path"; import { job } from "./engine.js"
const [packs, out, keep, ...args] = process.argv.slice(2), R = path.resolve(import.meta.dirname, "..")
const build = process.env.BUILD ?? "lua"
const create = (await import(`${R}/web/${build}.mjs`)).default
const module = await WebAssembly.compile(fs.readFileSync(`${R}/web/${build}.wasm`))
const load = (n) => ({ index: JSON.parse(fs.readFileSync(`${R}/packs/${n}.json`)), bytes: new Uint8Array(fs.readFileSync(`${R}/packs/${n}.bin`)) })
const r = await job(create, { module, packs: packs.split(",").map(load), args, keep: keep.split(",") })
for (const [f, d] of Object.entries(r.files)) { const p = out + f; fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, d) }
fs.mkdirSync(out,{recursive:true}); fs.writeFileSync(out + "/out.txt", r.out)
console.log(JSON.stringify({ code: r.code, setup: Math.round(r.setup), run: Math.round(r.run), heapMB: Math.round(r.heap / 1048576), files: Object.keys(r.files).length }))
if (r.code) console.log(r.out.slice(-1500))
process.exit(0)
