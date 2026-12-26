// An Emscripten file system over folders of a Store. The core sees what an engine writes and the
// other way round, without copies.
export function mountStore(FS, store, tops) {
  // The core changes files too, so Emscripten may not remember what it once found.
  const add = FS.hashAddNode; FS.hashAddNode = (n) => { if (!n.mount?.opts?.store) add(n) }
  const fail = (n) => { throw new FS.ErrnoError(n) }
  const missing = new FS.ErrnoError(44); missing.stack = ""
  const make = (parent, name, s, path) => { const n = FS.createNode(parent, name, s.kids ? 16895 : 33279, 0); n.s = s; n.path = path; n.node_ops = node_ops; n.stream_ops = stream_ops; return n }
  const sub = (p, name) => (p === "/" ? "" : p) + "/" + name
  const node_ops = {
    getattr({ s, mode }) { const t = new Date(s.mtime), size = s.kids ? 4096 : s.size; return { dev: 1, ino: s.ino, mode, nlink: s.links ?? 1, uid: 0, gid: 0, rdev: 0, size, atime: t, mtime: t, ctime: t, blksize: 4096, blocks: Math.ceil(size / 4096) } },
    setattr({ s }, a) { if (a.size != null) store.truncate(s, a.size); if (a.mtime != null) s.mtime = +a.mtime },
    lookup(parent, name) { const s = store.kid(parent.s, name, parent.path); if (!s) throw missing; return make(parent, name, s, sub(parent.path, name)) },
    mknod(parent, name, mode) { const s = (mode & 61440) === 16384 ? store.dir() : store.file(); parent.s.kids.set(name, s); parent.s.mtime = s.mtime; return make(parent, name, s, sub(parent.path, name)) },
    rename(old, dir, name) { const { s } = old, to = store.kid(dir.s, name, dir.path); if (to === s) return; if (to?.kids?.size) fail(55); if (s.links) s.links++; store.remove(old.parent.s, old.name); dir.s.kids.set(name, s); dir.s.mtime = Date.now(); old.name = name; old.path = sub(dir.path, name) },
    unlink(parent, name) { store.remove(parent.s, name) },
    rmdir(parent, name) { const s = store.kid(parent.s, name, parent.path); if (store.names(s, sub(parent.path, name)).length) fail(55); store.remove(parent.s, name) },
    readdir(node) { return [".", "..", ...store.names(node.s, node.path)] },
    symlink() { fail(63) },
  }
  const stream_ops = {
    read: ({ node }, to, at, n, pos) => store.readAt(node.s, pos, to.subarray(at, at + n)),
    write: ({ node }, from, at, n, pos) => { if (n) store.writeAt(node.s, pos, from.subarray(at, at + n)); return n },
    llseek(stream, offset, whence) { let p = offset; if (whence === 1) p += stream.position; else if (whence === 2 && !stream.node.s.kids) p += stream.node.s.size; if (p < 0) fail(28); return p },
  }
  for (const top of tops) {
    store.mkdir(top); let at = ""
    for (const s of top.split("/").slice(1)) { at += "/" + s; try { FS.mkdir(at) } catch {} }
    FS.mount({ mount: () => make(null, "/", store.find(top), top) }, { store }, top)
  }
}
