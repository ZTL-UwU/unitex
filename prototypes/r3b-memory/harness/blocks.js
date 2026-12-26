// Copies of an engine's memory in a file outside of the worker's memory. Every different block of
// 4 KB is there once, however many copies have it. Hashes are pairs of 32-bit numbers in typed
// arrays: as 64-bit numbers they would be millions of small objects, which WebKit keeps for long.
const SIZE = 4096, more = (a, n) => { const b = new Int32Array(Math.max(n, a.length * 2)); b.set(a); return b }
/** Finds the slot of a hash: a table with linear probing over `keys`, which has two numbers per slot. */
class Table {
  slots = new Int32Array(1 << 17).fill(-1); size = 0; keys = new Int32Array(1 << 16)
  at(lo, hi) { const { slots, keys } = this, mask = slots.length - 1; let i = lo & mask; for (;;) { const s = slots[i]; if (s < 0 || (keys[2 * s] === lo && keys[2 * s + 1] === hi)) return i; i = (i + 1) & mask } }
  get(lo, hi) { return this.slots[this.at(lo, hi)] }
  add(lo, hi, slot) {
    if (2 * slot + 1 >= this.keys.length) this.keys = more(this.keys, 2 * slot + 2)
    if (2 * ++this.size > this.slots.length) { const old = this.slots; this.slots = new Int32Array(old.length * 2).fill(-1); for (const s of old) if (s >= 0) this.slots[this.at(this.keys[2 * s], this.keys[2 * s + 1])] = s }
    const i = this.at(lo, hi); this.keys[2 * slot] = lo; this.keys[2 * slot + 1] = hi; this.slots[i] = slot
  }
  delete(slot) {
    const { slots, keys } = this, mask = slots.length - 1; let i = this.at(keys[2 * slot], keys[2 * slot + 1]); this.size--
    // Moves back whatever would not be found any more after a gap here.
    for (let j = i; ;) { j = (j + 1) & mask; const s = slots[j]; if (s < 0) break; const home = keys[2 * s] & mask; if (((j - home) & mask) >= ((j - i) & mask)) { slots[i] = s; i = j } }
    slots[i] = -1
  }
}
export class Blocks {
  table = new Table(); count = new Int32Array(1 << 15); free = []; end = 0; prev = null; used = 0; limit = Infinity
  constructor(file, module) { this.file = file; this.module = module }
  use(memory) { this.memory = memory; const x = new WebAssembly.Instance(this.module, { env: { memory } }).exports; this.hash = x.hash; this.high = x.high }
  look(n) { const h = new Int32Array(2 * n), { hash, high } = this; for (let i = 0; i < n; i++) { h[2 * i] = hash(i * SIZE); h[2 * i + 1] = high() } return h }
  /** Runs of neighbours in memory that are neighbours in the file too: work(first, slot, blocks). */
  runs(list, ids, work) { for (let i = 0; i < list.length;) { let k = 1; while (i + k < list.length && k < 1024 && list[i + k] === list[i] + k && ids[list[i + k]] === ids[list[i]] + k) k++; work(list[i], ids[list[i]], k); i += k } }
  /** Gives null if the copy would make the file larger than `limit` bytes. */
  save(bytes, must = false) {
    const n = Math.ceil(bytes / SIZE), h = this.look(n), { table } = this; let add = 0; for (let i = 0; i < n; i++) if (table.get(h[2 * i], h[2 * i + 1]) < 0) add++
    if (!must && (this.end + Math.max(0, add - this.free.length)) * SIZE > this.limit) return null
    const ids = new Int32Array(n), made = [], heap = new Uint8Array(this.memory.buffer); this.free.sort((a, b) => b - a)
    for (let i = 0; i < n; i++) {
      let s = table.get(h[2 * i], h[2 * i + 1])
      if (s < 0) { s = this.free.length ? this.free.pop() : this.end++; if (s >= this.count.length) this.count = more(this.count, s + 1); table.add(h[2 * i], h[2 * i + 1], s); this.count[s] = 0; made.push(i) }
      ids[i] = s; this.count[s]++
    }
    this.runs(made, ids, (at, slot, k) => this.file.write(slot * SIZE, heap.subarray(at * SIZE, (at + k) * SIZE)))
    this.used += made.length; return (this.prev = { h, ids, bytes, made: made.length * SIZE })
  }
  /** Puts a copy back. `now` is where the heap ends at the moment. */
  load(s, now) {
    const n = s.ids.length, heap = new Uint8Array(this.memory.buffer), h = this.look(n), other = []; for (let i = 0; i < n; i++) if (h[2 * i] !== s.h[2 * i] || h[2 * i + 1] !== s.h[2 * i + 1]) other.push(i)
    this.runs(other, s.ids, (at, slot, k) => this.file.read(slot * SIZE, heap.subarray(at * SIZE, (at + k) * SIZE)))
    if (now > n * SIZE) heap.fill(0, n * SIZE, now); this.prev = s; return other.length * SIZE
  }
  drop(s) { if (this.prev === s) this.prev = null; for (const i of s.ids) if (--this.count[i] === 0) { this.table.delete(i); this.free.push(i); this.used-- } }
}
