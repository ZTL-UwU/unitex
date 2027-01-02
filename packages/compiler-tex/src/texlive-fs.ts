import type { Texlive } from "./texlive.ts"
import type { EmscriptenNode } from "./types.ts"

/** The parts of Emscripten's file system that mounting needs. */
export interface MountFs {
  ErrnoError: new (errno: number) => Error
  createNode(
    parent: unknown,
    name: string,
    mode: number,
    device: number
  ): object
  mount(type: unknown, options: object, path: string): void
  mkdirTree(path: string): void
  writeFile(path: string, data: Uint8Array): void
  lookupPath(path: string, ...rest: unknown[]): { node: LazyNode }
}

interface TexNode {
  id: number
  mode: number
  path: string
}
type Ops = Record<string, (...args: never[]) => unknown>
interface LazyNode extends EmscriptenNode {
  node_ops: Ops
  stream_ops: Ops
}

const root = "/texmf-dist"
const caches = "/var/lib/texmf"
/**
 * When the files were changed, as luaotfload's caches in the bundle say: `epoch`
 * in tooling/texlive/engine.mjs. With another date, each font is parsed again.
 */
const date = new Date(1_772_323_200_000)
const errors = { noEntry: 44, invalid: 28 }

/**
 * Shows the files of TeX Live to the engine, and gets each one when TeX reads it.
 * `replaced` has files that are ours instead.
 */
export function mountTexlive(
  fs: MountFs,
  texlive: Texlive,
  replaced: ReadonlyMap<string, Uint8Array>
) {
  const sizeOf = (path: string): number | null => {
    const own = replaced.get(path)
    if (own) return own.length
    const found = texlive.find(path)
    return found === null || found === "folder" ? null : found.size
  }
  const read = (path: string) => replaced.get(path) ?? texlive.read(path)!

  const missing = new fs.ErrnoError(errors.noEntry)
  // It is thrown a million times, and the stack takes the most time.
  missing.stack = ""

  const node_ops = {
    getattr(node: TexNode) {
      const size = sizeOf(node.path) ?? 4096
      return {
        dev: 1,
        ino: node.id,
        mode: node.mode,
        nlink: 1,
        uid: 0,
        gid: 0,
        rdev: 0,
        size,
        atime: date,
        mtime: date,
        ctime: date,
        blksize: 4096,
        blocks: Math.ceil(size / 4096),
      }
    },
    lookup(parent: TexNode, name: string) {
      const path = `${parent.path}/${name}`
      if (!replaced.has(path) && texlive.find(path) === null) throw missing
      return make(parent, name, path)
    },
    readdir: ({ path }: TexNode) => [".", "..", ...(texlive.list(path) ?? [])],
  }
  const stream_ops = {
    read(
      stream: { data?: Uint8Array; node: TexNode },
      to: Uint8Array,
      at: number,
      length: number,
      position: number
    ) {
      const data = (stream.data ??= read(stream.node.path))
      const part = data.subarray(position, position + length)
      to.set(part, at)
      return part.length
    },
    llseek(
      stream: { position: number; node: TexNode },
      offset: number,
      whence: number
    ) {
      let position = offset
      if (whence === 1) position += stream.position
      if (whence === 2) position += sizeOf(stream.node.path) ?? 0
      if (position < 0) throw new fs.ErrnoError(errors.invalid)
      return position
    },
  }
  const make = (parent: unknown, name: string, path: string) => {
    const isFolder = texlive.find(path) === "folder"
    const mode = isFolder ? 0o40555 : 0o100444
    const node = fs.createNode(parent, name, mode, 0)
    return Object.assign(node, { path, node_ops, stream_ops })
  }
  fs.mkdirTree(root)
  fs.mount({ mount: () => make(null, "/", root) }, {}, root)

  // Luaotfload also writes there, so these are ordinary files that come late.
  const visit = (folder: string) => {
    fs.mkdirTree(folder)
    for (const name of texlive.list(folder) ?? []) {
      const path = `${folder}/${name}`
      const found = texlive.find(path)
      if (found === "folder") visit(path)
      else if (found) addLater(fs, path, found.size, () => texlive.read(path)!)
    }
  }
  visit(caches)
}

/** An ordinary file whose content comes when someone opens it. */
function addLater(
  fs: MountFs,
  path: string,
  size: number,
  read: () => Uint8Array
) {
  fs.writeFile(path, new Uint8Array(0))
  const { node } = fs.lookupPath(path)
  const { node_ops, stream_ops } = node
  const load = () => {
    if (node.node_ops === node_ops) return
    // Someone may have written it since, as when a checkpoint came back.
    if (!node.usedBytes) {
      // If this fails, the next one who opens the file asks again.
      node.contents = read()
      node.usedBytes = size
    }
    Object.assign(node, { node_ops, stream_ops })
  }
  const after =
    (call: (...args: never[]) => unknown) =>
    (...args: never[]) => {
      load()
      return call(...args)
    }
  node.node_ops = {
    ...node_ops,
    getattr: (...args: never[]) => ({
      ...(node_ops.getattr!(...args) as object),
      size,
    }),
    setattr: after(node_ops.setattr!),
  }
  node.stream_ops = Object.fromEntries(
    Object.entries(stream_ops).map(([name, call]) => [name, after(call)])
  )
}
