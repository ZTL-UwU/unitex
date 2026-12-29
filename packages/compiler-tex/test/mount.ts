import type { EmscriptenFS } from "../src/types.ts"
export const PINNED_EPOCH_S = 1772323200
export const PINNED_EPOCH_MS = 1000 * PINNED_EPOCH_S

export function mountTexmf(
  fs: EmscriptenFS & Record<string, unknown>,
  sizes: ReadonlyMap<string, number>,
  read: (path: string) => Uint8Array
): void {
  const dirname = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/"
  const basename = (p: string) => p.split("/").pop()!
  const root = "/texmf-dist"
  const dirs = new Map<string, Set<string>>()
  for (const name of sizes.keys()) {
    for (let p = name; p !== "/"; p = dirname(p)) {
      const dir = dirname(p)
      let children = dirs.get(dir)
      if (!children) {
        children = new Set()
        dirs.set(dir, children)
      }
      const base = basename(p)
      if (children.has(base)) break
      children.add(base)
    }
  }
  const ErrnoError = fs.ErrnoError as new (code: number) => Error
  const missing = new ErrnoError(44)
  const time = new Date(PINNED_EPOCH_S * 1000)
  const ops = {
    getattr(node: { path: string; id: number; mode: number }) {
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
    lookup(parent: { path: string }, name: string) {
      if (!dirs.get(parent.path)?.has(name)) throw missing
      return make(parent, name, parent.path + "/" + name)
    },
    readdir(node: { path: string }) {
      return [".", "..", ...(dirs.get(node.path) ?? [])]
    },
  }
  const streams = {
    read(
      stream: { bytes?: Uint8Array; node: { path: string } },
      to: Uint8Array,
      at: number,
      n: number,
      pos: number
    ) {
      const bytes = (stream.bytes ??= read(stream.node.path))
      const part = bytes.subarray(pos, pos + n)
      to.set(part, at)
      return part.length
    },
    llseek(
      stream: { position: number; node: { path: string } },
      offset: number,
      whence: number
    ) {
      if (whence === 1) offset += stream.position
      if (whence === 2) offset += sizes.get(stream.node.path) ?? 0
      if (offset < 0) throw new ErrnoError(28)
      return offset
    },
  }
  const createNode = fs.createNode as (
    parent: unknown,
    name: string,
    mode: number,
    dev: number
  ) => Record<string, unknown>
  function make(parent: unknown, name: string, path: string) {
    const node = createNode(
      parent,
      name,
      dirs.has(path) ? 0o40555 : 0o100444,
      0
    )
    Object.assign(node, { path, node_ops: ops, stream_ops: streams })
    return node
  }
  fs.mkdir(root)
  const mountFn = fs.mount as (
    type: { mount: () => unknown },
    opts: Record<string, unknown>,
    mountpoint: string
  ) => void
  mountFn({ mount: () => make(null, "/", root) }, {}, root)

  for (const path of sizes.keys()) {
    if (path.startsWith("/var/")) {
      fs.mkdirTree(dirname(path))
      fs.writeFile(path, read(path))
    }
  }
}
