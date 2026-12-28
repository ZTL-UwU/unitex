const posix = {
  dirname: (p) => p.slice(0, p.lastIndexOf("/")) || "/",
  basename: (p) => p.split("/").pop(),
}
const root = "/texmf-dist",
  epoch = 1772323200
export function mount(FS, sizes, read) {
  const dirs = new Map()
  for (const name of sizes.keys()) {
    for (let p = name; p !== "/"; p = posix.dirname(p)) {
      const dir = posix.dirname(p)
      if (!dirs.has(dir)) dirs.set(dir, new Set())
      const children = dirs.get(dir)
      const base = posix.basename(p)
      if (children.has(base)) break
      children.add(base)
    }
  }
  const missing = new FS.ErrnoError(44)
  const time = new Date(epoch * 1000)
  const ops = {
    getattr(node) {
      const size = sizes.get(node.path) ?? 4096
      return {
        dev: 1,
        ino: node.id,
        mode: node.mode,
        nlink: 1,
        uid: 0,
        gid: 0,
        rdev: 0,
        size,
        atime: time,
        mtime: time,
        ctime: time,
        blksize: 4096,
        blocks: Math.ceil(size / 4096),
      }
    },
    lookup(parent, name) {
      if (!dirs.get(parent.path)?.has(name)) throw missing
      return make(parent, name, parent.path + "/" + name)
    },
    readdir(node) {
      return [".", "..", ...dirs.get(node.path)]
    },
  }
  const streams = {
    read(stream, to, at, n, pos) {
      const bytes = (stream.bytes ??= read(stream.node.path))
      const part = bytes.subarray(pos, pos + n)
      to.set(part, at)
      return part.length
    },
    llseek(stream, offset, whence) {
      if (whence === 1) offset += stream.position
      if (whence === 2) offset += sizes.get(stream.node.path)
      if (offset < 0) throw new FS.ErrnoError(28)
      return offset
    },
  }
  function make(parent, name, path) {
    const node = FS.createNode(
      parent,
      name,
      dirs.has(path) ? 0o40555 : 0o100444,
      0
    )
    Object.assign(node, { path, node_ops: ops, stream_ops: streams })
    return node
  }
  FS.mkdir(root)
  FS.mount({ mount: () => make(null, "/", root) }, {}, root)
  // Luaotfload writes new entries beside the supplied name database.
  for (const path of sizes.keys())
    if (path.startsWith("/var/")) {
      FS.mkdirTree(posix.dirname(path))
      FS.writeFile(path, read(path))
    }
}
