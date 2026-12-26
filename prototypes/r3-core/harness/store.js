// Files in memory, shared by the core (through WASI) and the engines (through Emscripten). A
// folder of the real disk can lie underneath, read only and lazy: see `disk.mjs`.
let nextIno = 1
export const now = () => performance.timeOrigin + performance.now()
export class Store {
  root = this.dir()
  /** (path) => { stat, list, read } or null, for what only the lower layer has. */
  lower = null
  dir() { return { ino: nextIno++, kids: new Map(), mtime: now(), gone: new Set() } }
  file(data = new Uint8Array(0)) { return { ino: nextIno++, data, size: data.length, mtime: now(), links: 1 } }
  split(path) { const p = []; for (const s of path.split("/")) { if (!s || s === ".") continue; if (s === "..") p.pop(); else p.push(s) } return p }
  kid(dir, name, at) {
    const k = dir.kids.get(name); if (k) return k
    if (!this.lower || !dir.lower || dir.gone.has(name)) return null
    const n = this.lower(at === "/" ? "/" + name : at + "/" + name, this); if (n) dir.kids.set(name, n)
    return n
  }
  find(path) { let n = this.root, at = "/"; for (const s of this.split(path)) { if (!n?.kids) return null; n = this.kid(n, s, at); at = at === "/" ? "/" + s : at + "/" + s } return n }
  parent(path) { const p = this.split(path), name = p.pop(); return [this.find("/" + p.join("/")), name] }
  /** Reads a lazy file. */
  load(n) { if (n.lazy) { n.data = n.lazy(); n.size = n.data.length; n.lazy = null } return n }
  bytes(n) { this.load(n); return n.data.subarray(0, n.size) }
  mkdir(path) { let n = this.root, at = "/"; for (const s of this.split(path)) { let k = this.kid(n, s, at); if (!k) { k = this.dir(); n.kids.set(s, k); n.mtime = now() } n = k; at = at === "/" ? "/" + s : at + "/" + s } return n }
  /** A new file, or the old one emptied. The bytes become the file's own. */
  put(path, data) { const i = path.lastIndexOf("/"); const d = this.mkdir(path.slice(0, i) || "/"), name = path.slice(i + 1), f = this.kid(d, name, path.slice(0, i) || "/"); if (f?.data || f?.lazy) { f.lazy = null; f.data = data; f.size = data.length; f.mtime = now(); return f } const g = this.file(data); d.kids.set(name, g); d.mtime = now(); return g }
  read(path) { const n = this.find(path); return n && !n.kids ? this.bytes(n) : null }
  readAt(n, at, to) { const b = this.bytes(n), k = Math.min(to.length, Math.max(0, b.length - at)); if (k > 0) to.set(b.subarray(at, at + k)); return Math.max(0, k) }
  writeAt(n, at, from) {
    this.load(n); const end = at + from.length
    if (end > n.data.length || n.shared) { const d = new Uint8Array(end > n.data.length ? Math.max(end, n.data.length * 2, 4096) : n.data.length); d.set(n.data.subarray(0, n.size)); n.data = d; n.shared = false }
    n.data.set(from, at); if (end > n.size) n.size = end; n.mtime = now()
  }
  truncate(n, size) { this.load(n); if (size < n.size && !n.shared) n.data.fill(0, size, n.size); if (size > n.data.length || n.shared) { const d = new Uint8Array(size); d.set(n.data.subarray(0, Math.min(size, n.size))); n.data = d; n.shared = false } n.size = size; n.mtime = now() }
  names(n, path) { if (n.lower && !n.listed) { this.listing = true; for (const k of this.lower.list(path)) this.kid(n, k, path); this.listing = false; n.listed = true } return [...n.kids.keys()] }
  remove(dir, name) { const k = dir.kids.get(name); if (k?.links) k.links--; dir.kids.delete(name); dir.gone.add(name); dir.mtime = now() }
}
