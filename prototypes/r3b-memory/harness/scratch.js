// Room outside of the worker's memory: a file with `read(at, to)` and `write(at, from)`.
export class Scratch {
  free = []; end = 0; high = 0
  get used() { return this.end - this.free.reduce((a, [, n]) => a + n, 0) }
  constructor(file) { this.file = file; this.lost = new FinalizationRegistry((s) => s.free()) }
  take(size) { size = (size + 4095) & ~4095; for (const [i, [at, n]] of this.free.entries()) if (n >= size) { if (n === size) this.free.splice(i, 1); else this.free[i] = [at + size, n - size]; return at } const at = this.end; this.end += size; return at }
  give(at, size) {
    size = (size + 4095) & ~4095; const f = this.free; let lo = 0, hi = f.length; while (lo < hi) { const m = (lo + hi) >> 1; if (f[m][0] < at) lo = m + 1; else hi = m }
    if (lo < f.length && at + size === f[lo][0]) { size += f[lo][1]; f.splice(lo, 1) } if (lo > 0 && f[lo - 1][0] + f[lo - 1][1] === at) f[lo - 1][1] += size; else f.splice(lo, 0, [at, size])
  }
  /** Puts bytes there and gives a function that gets them back. */
  spill = (data) => {
    const size = data.length, at = this.take(size); this.file.write(at, data); let there = true
    const read = (from = 0, to = size) => { const d = new Uint8Array(to - from); this.file.read(at + from, d); return d }, free = () => { if (there) { there = false; this.give(at, size) } }
    read.free = free; this.lost.register(read, { free }); return read
  }
}
