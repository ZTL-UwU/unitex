// Files of a worker, shared by the core (through WASI) and the engines (through Emscripten).
// What nobody used lately is not in memory: a file of the lower layer is read again when needed,
// and a written one goes to `spill`, which is outside of the worker.
let nextIno = 1
export const now = () => performance.timeOrigin + performance.now()
/** Bytes of a file. Snapshots share them with it, so what they have (`fixed`) never changes. */
class Blob { constructor(data, lazy = null) { this.data = data; this.lazy = lazy; this.dirty = !lazy; this.fixed = 0; this.used = data?.length ?? 0 } }
const release = (d) => { if (d.byteLength && d.byteLength === d.buffer.byteLength) d.buffer.transfer?.(0) }
export class Store {
  /** What is no longer needed. The browser would keep it until it cleans up, which can be hundreds of MB later. */
  waste = []; sweep() { for (const d of this.waste.splice(0)) release(d) }
  /** Blobs with a place in `spill`. `collect` gives back the places of those that nobody has any more: snapshots share blobs, so dropping one does not tell. */
  outside = new Set()
  collect(others) {
    const live = new Set(others), walk = (n) => { for (const k of n.kids.values()) k.kids ? walk(k) : live.add(k.blob) }; walk(this.root)
    for (const b of this.outside) if (b.dirty || !b.lazy?.free) this.outside.delete(b); else if (!live.has(b)) { b.lazy.free(); b.lazy = null; this.outside.delete(b); if (this.held.has(b)) this.drop(b); if (b.data) { this.waste.push(b.data); b.data = null } }
  }
  root = this.dir(); lower = null; spill = null; budget = 24e6; held = new Map(); total = 0; last = null; reads = 0; spilled = 0
  dir() { return { ino: nextIno++, kids: new Map(), mtime: now(), gone: new Set() } }
  file(data = new Uint8Array(0)) { const n = { ino: nextIno++, blob: new Blob(data), size: data.length, mtime: now(), links: 1 }; if (data.length) this.touch(n.blob); return n }
  /** A file that `read` gets when it is needed. `from` names it for the other worker. */
  lazy(size, read, from) { return { ino: nextIno++, blob: new Blob(null, read), size, mtime: 0, links: 1, from } }
  split(path) { const p = []; for (const s of path.split("/")) { if (!s || s === ".") continue; if (s === "..") p.pop(); else p.push(s) } return p }
  kid(dir, name, at) {
    const k = dir.kids.get(name); if (k) return k
    if (!this.lower || !dir.lower || dir.gone.has(name)) return null
    const n = this.lower(at === "/" ? "/" + name : at + "/" + name, this); if (n) dir.kids.set(name, n)
    return n
  }
  find(path) { let n = this.root, at = "/"; for (const s of this.split(path)) { if (!n?.kids) return null; n = this.kid(n, s, at); at = at === "/" ? "/" + s : at + "/" + s } return n }
  parent(path) { const p = this.split(path), name = p.pop(); return [this.find("/" + p.join("/")), name] }
  /** Marks a blob as used now and lets go of the ones that were not used for longest. */
  touch(b) {
    // Small ones that were written stay, and are not counted.
    if (b.dirty && b.data.length < 65536) { if (this.held.has(b)) this.drop(b); return }
    if (this.last === b && this.held.get(b) === b.data.length) return
    const size = b.data.length; this.total += size - (this.held.get(b) ?? 0); this.held.delete(b); this.held.set(b, size); this.last = b
    if (this.total > this.budget) for (const [o, n] of this.held) {
      if (o === b) continue
      if (o.dirty) { if (!this.spill) continue; try { o.lazy = this.spill(o.data.subarray(0, o.used)) } catch { continue } this.outside.add(o); o.dirty = false; this.spilled += o.used }
      this.waste.push(o.data); o.data = null; this.drop(o); if (this.total <= this.budget) break
    }
  }
  bytesOf(b) { if (!b.data) { b.data = b.lazy(0); b.used = b.data.length; this.reads += b.used } this.touch(b); return b.data }
  bytes(n) { return this.bytesOf(n.blob).subarray(0, n.size) }
  mkdir(path) { let n = this.root, at = "/"; for (const s of this.split(path)) { let k = this.kid(n, s, at); if (!k) { k = this.dir(); n.kids.set(s, k); n.mtime = now() } n = k; at = at === "/" ? "/" + s : at + "/" + s } return n }
  /** A new file, or the old one with other bytes, which become the file's own. */
  put(path, data) { const i = path.lastIndexOf("/"), at = path.slice(0, i) || "/", d = this.mkdir(at), name = path.slice(i + 1), f = this.kid(d, name, at); if (f && !f.kids) { this.set(f, data); return f } const g = this.file(data); d.kids.set(name, g); d.mtime = now(); return g }
  set(n, data) { if (!n.blob.fixed) { this.drop(n.blob); n.blob.lazy?.free?.(); if (n.blob.data) this.waste.push(n.blob.data) } n.blob = new Blob(data); n.size = data.length; n.mtime = now(); n.from = undefined; if (data.length) this.touch(n.blob) }
  link(from, path) { const n = this.find(from), i = path.lastIndexOf("/"), d = this.mkdir(path.slice(0, i) || "/"); n.links++; d.kids.set(path.slice(i + 1), n); d.mtime = now(); return n }
  read(path) { const n = this.find(path); return n && !n.kids ? this.bytes(n) : null }
  readAt(n, at, to) {
    const k = Math.min(to.length, Math.max(0, n.size - at)), b = n.blob; if (k <= 0) return 0
    // Of a large file that is not in memory only a part is read, with some more after it.
    if (!b.data && n.size > 1e6) {
      let w = this.window; if (!w || w.b !== b || at < w.at || at + k > w.at + w.data.length) { if (w) release(w.data); w = this.window = { b, at, data: b.lazy(at, Math.min(n.size, at + Math.max(k, 262144))) }; this.reads += w.data.length }
      to.set(w.data.subarray(at - w.at, at - w.at + k)); return k
    }
    to.set(this.bytes(n).subarray(at, at + k)); return k
  }
  /** The file's bytes for somebody else, who may keep them. */
  copy(n) { const b = n.blob; if (b.data) return b.data.slice(0, n.size); this.reads += n.size; return b.lazy(0, n.size) }
  /** The file's bytes to write to, with room for `size` and `keep` of the old ones. `fresh` leaves the old blob as it is. */
  own(n, size, keep, fresh) {
    const old = this.bytesOf(n.blob); let b = n.blob
    if (fresh || size > old.length) { const d = new Uint8Array(fresh ? size : Math.max(size, old.length * 2, 4096)); d.set(old.subarray(0, keep)); if (fresh) b = n.blob = new Blob(d); else { this.waste.push(old); b.data = d } }
    b.dirty = true; b.lazy?.free?.(); b.lazy = null; n.from = undefined; n.mtime = now(); return b
  }
  writeAt(n, at, from) { const end = Math.max(at + from.length, n.size), b = this.own(n, end, n.size, at < n.blob.fixed); b.data.set(from, at); n.size = b.used = end; this.touch(b) }
  truncate(n, size) { const old = n.size, b = this.own(n, size, Math.min(size, old), size < n.blob.fixed); if (size < old) b.data.fill(0, size, old); n.size = b.used = size; if (b.data.length) this.touch(b); else this.held.has(b) && this.drop(b) }
  drop(b) { this.total -= this.held.get(b) ?? 0; this.held.delete(b); if (this.last === b) this.last = null }
  names(n, path) { if (n.lower && !n.listed) { this.listing = true; for (const k of this.lower.list(path)) this.kid(n, k, path); this.listing = false; n.listed = true } return [...n.kids.keys()] }
  remove(dir, name) { const k = dir.kids.get(name); if (k?.links && --k.links === 0 && !k.blob.fixed) { this.drop(k.blob); k.blob.lazy?.free?.() } dir.kids.delete(name); dir.gone.add(name); dir.mtime = now() }
}
