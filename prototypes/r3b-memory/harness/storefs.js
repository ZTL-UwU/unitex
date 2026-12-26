// An Emscripten file system over folders of a Store. The core sees what an engine writes and the
// other way round, without copies.
export function mountStore(FS, store, tops, alias = new Map(), onmissing) {
  // Names that stand for others, so that an engine can go on in another folder.
  const real = (n) => alias.get(n) ?? n, paths = new Map(); let version = alias.v
  const actual = (p) => { if (!alias.size) return p; if (version !== alias.v) { paths.clear(); version = alias.v } let a = paths.get(p); if (a === undefined) paths.set(p, (a = p.split("/").map(real).join("/"))); return a }
  // The core changes files too, so Emscripten may not remember what it once found.
  const add = FS.hashAddNode; FS.hashAddNode = (n) => { if (!n.mount?.opts?.store) add(n) }
  const fail = (n) => { throw new FS.ErrnoError(n) }
  const missing = new FS.ErrnoError(44); missing.stack = ""
  const make = (parent, name, s, path) => { const n = FS.createNode(parent, name, s.kids ? 16895 : 33279, 0); n.s = s; n.path = path; n.node_ops = node_ops; n.stream_ops = stream_ops; return n }
  const sub = (p, name) => (p === "/" ? "" : p) + "/" + name
  const node_ops = {
    getattr({ s, mode }) { const t = new Date(s.mtime), size = s.kids ? 4096 : s.size; return { dev: 1, ino: s.ino, mode, nlink: s.links ?? 1, uid: 0, gid: 0, rdev: 0, size, atime: t, mtime: t, ctime: t, blksize: 4096, blocks: Math.ceil(size / 4096) } },
    setattr({ s }, a) { if (a.size != null) store.truncate(s, a.size); if (a.mtime != null) s.mtime = +a.mtime },
    // Keeps the nodes: the engine looks up the same names a million times, and new ones would be a GB to clean up.
    lookup(parent, name) {
      const as = real(name), s = parent.s.kids?.get(as) ?? store.kid(parent.s, as, actual(parent.path)); if (!s) { onmissing?.(sub(parent.path, name)); throw missing }
      const known = (parent.known ??= new Map()), old = known.get(name); if (old && old.s === s && old.name === name && old.parent === parent) return old
      const n = make(parent, name, s, sub(parent.path, name)); known.set(name, n); return n
    },
    mknod(parent, name, mode) { const s = (mode & 61440) === 16384 ? store.dir() : store.file(); parent.s.kids.set(real(name), s); parent.s.mtime = s.mtime; return make(parent, name, s, sub(parent.path, name)) },
    rename(old, dir, name) { const { s } = old, to = store.kid(dir.s, name, actual(dir.path)); if (to === s) return; if (to?.kids?.size) fail(55); if (s.links) s.links++; store.remove(old.parent.s, old.name); dir.s.kids.set(name, s); dir.s.mtime = Date.now(); old.name = name; old.path = sub(dir.path, name) },
    unlink(parent, name) { store.remove(parent.s, name) },
    rmdir(parent, name) { const s = store.kid(parent.s, name, actual(parent.path)); if (store.names(s, actual(sub(parent.path, name))).length) fail(55); store.remove(parent.s, name) },
    readdir(node) { return [".", "..", ...store.names(node.s, actual(node.path))] },
    symlink() { fail(63) },
  }
  const stream_ops = {
    read: ({ node, entry }, to, at, n, pos) => { const k = store.readAt(node.s, pos, to.subarray(at, at + n)); if (entry && pos + k > entry.pos) entry.pos = pos + k; return k },
    write: ({ node }, from, at, n, pos) => { if (n) store.writeAt(node.s, pos, from.subarray(at, at + n)); return n },
    llseek(stream, offset, whence) { let p = offset; if (whence === 1) p += stream.position; else if (whence === 2 && !stream.node.s.kids) p += stream.node.s.size; if (p < 0) fail(28); return p },
  }
  for (const top of tops) {
    store.mkdir(top); let at = ""
    for (const s of top.split("/").slice(1)) { at += "/" + s; try { FS.mkdir(at) } catch {} }
    FS.mount({ mount: () => make(null, "/", store.find(top), top) }, { store }, top)
  }
}
