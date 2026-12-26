// A file system with little memory gives the same as a Map.
import { Store } from "./store.js"; import { Scratch } from "./scratch.js"
let mem = new Uint8Array(1 << 28); const s = new Store(); s.budget = 1e6; s.spill = new Scratch({ write: (at, d) => mem.set(d, at), read: (at, d) => d.set(mem.subarray(at, at + d.length)) }).spill
let seed = 1; const r = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n }; const want = new Map(), snaps = []
const same = (a, b) => Buffer.compare(a, b) === 0
for (let i = 0; i < 100000; i++) { if (i % 2000 === 0) await new Promise((r) => setTimeout(r, 1))
  const p = "/w/" + r(30), n = s.find(p), w = want.get(p), k = r(100)
  if (k < 20) { const d = new Uint8Array(r(k === 1 ? 2500000 : 200000)).fill(r(256)); s.put(p, d.slice()); want.set(p, d) }
  else if (!n) continue
  else if (k < 60) { const at = k < 50 ? n.size : r(n.size + 1), d = new Uint8Array(r(5000)).fill(r(256)); s.writeAt(n, at, d); const e = new Uint8Array(Math.max(w.length, at + d.length)); e.set(w); e.set(d, at); want.set(p, e) }
  else if (k < 62) { const z = r(n.size + 1); s.truncate(n, z); want.set(p, w.slice(0, z)) }
  else if (k < 64) { n.blob.fixed = Math.max(n.blob.fixed, n.size); snaps.push([n.blob, n.size, w]); if (snaps.length > 20) snaps.shift() }
  else if (k < 65) { s.remove(...s.parent(p)); want.delete(p) }
  else if (k < 80) { const at = r(n.size + 1), d = new Uint8Array(r(9000)), z = s.readAt(n, at, d); if (!same(d.subarray(0, z), w.subarray(at, at + d.length))) throw new Error("part differs at " + i) }
  else if (k < 85) { if (!same(s.copy(n), w)) throw new Error("copy differs at " + i) }
  else if (!same(s.bytes(n), w)) throw new Error("differs at " + i)
  if (k === 99 && snaps.length) { const [b, z, w] = snaps[r(snaps.length)]; if (!same(s.bytesOf(b).subarray(0, z), w)) throw new Error("snapshot differs at " + i) }
  if (r(4) === 0) s.sweep()
  if (i % 500 === 0) s.collect(snaps.map(([b]) => b))
  if (s.total > 1e6 + 12e6) throw new Error("holds " + s.total)
}
console.log("ok", s.total, s.spilled, s.reads)
