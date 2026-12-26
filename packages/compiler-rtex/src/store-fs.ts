import { rememberedPaths } from "./limits.ts"
import type { FileSystem, FsNode, FsStream } from "./host-module.ts"
import {
  join,
  type FileNode,
  type FolderNode,
  type Node,
  type Store,
} from "./store.ts"

const folderMode = 0o40777
const fileMode = 0o100777
const errors = { noEntry: 44, notEmpty: 55, notAllowed: 63 }

/** Other names for folders, so that an engine can go on in another one. */
export class Aliases {
  readonly #names = new Map<string, string>()
  readonly #paths = new Map<string, string>()

  replace(names: Iterable<readonly [string, string]>) {
    this.#names.clear()
    for (const [name, real] of names) this.#names.set(name, real)
    this.#paths.clear()
  }
  name = (name: string) => this.#names.get(name) ?? name
  path(path: string): string {
    if (this.#names.size === 0) return path
    let real = this.#paths.get(path)
    if (real === undefined) {
      real = path.split("/").map(this.name).join("/")
      // A document can ask for any number of them.
      if (this.#paths.size >= rememberedPaths) this.#paths.clear()
      this.#paths.set(path, real)
    }
    return real
  }
}

export interface MountOptions {
  store: Store
  /** Folders at the top that the engine sees. */
  tops: readonly string[]
  aliases?: Aliases
  /** Called for each path that the engine looked for and did not find. */
  onMissing?: (path: string) => void
}

/** Shows folders of a store to an engine. `StorageFull` ends it: see `Engine`. */
export function mountStore(
  fs: FileSystem,
  { store, tops, aliases = new Aliases(), onMissing }: MountOptions
) {
  const { name: real } = aliases
  fs.opener = {
    openNodes: () =>
      fs.streams.flatMap((stream) =>
        stream?.node?.stored ? [stream.node.stored] : []
      ),
  }
  store.addOpener(fs.opener)

  // The core changes files too, so Emscripten may not remember what it found.
  const add = fs.hashAddNode
  fs.hashAddNode = (node) => {
    if (!node.mount?.opts?.store) add(node)
  }

  const missing = new fs.ErrnoError(errors.noEntry)
  // It is thrown a million times, and the stack takes the most time.
  missing.stack = ""

  const make = (
    parent: FsNode | null,
    name: string,
    stored: Node,
    path: string
  ): FsNode => {
    const mode = stored.kids ? folderMode : fileMode
    const node = fs.createNode(parent, name, mode, 0)
    return Object.assign(node, { stored, path, node_ops, stream_ops })
  }
  const folderOf = ({ stored }: FsNode) => stored as FolderNode
  const child = (parent: FsNode, name: string) =>
    store.child(folderOf(parent), real(name))
  const isEmpty = (node: FolderNode) => store.names(node).length === 0

  const node_ops = {
    getattr({ stored, mode }: FsNode) {
      const time = new Date(stored.mtime)
      const size = stored.kids ? 4096 : stored.size
      return {
        dev: 1,
        ino: stored.ino,
        mode,
        nlink: stored.kids ? 1 : stored.links,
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
    setattr(
      { stored }: FsNode,
      { size, mtime }: { size?: number; mtime?: Date | number }
    ) {
      if (size != null && !stored.kids) store.truncate(stored, size)
      if (mtime != null) stored.mtime = Number(mtime)
    },
    /**
     * Keeps the nodes: an engine looks up the same names a million times, and new
     * ones would leave a GB to clean up.
     */
    lookup(parent: FsNode, name: string) {
      const stored = child(parent, name)
      if (!stored) {
        onMissing?.(join(parent.path, name))
        throw missing
      }
      const known = (parent.known ??= new Map())
      const old = known.get(name)
      if (
        old?.stored === stored &&
        old.name === name &&
        old.parent === parent
      ) {
        return old
      }
      const node = make(parent, name, stored, join(parent.path, name))
      known.set(name, node)
      return node
    },
    mknod(parent: FsNode, name: string, mode: number) {
      const isFolder = (mode & 0o170000) === 0o40000
      const stored = isFolder ? store.newFolder() : store.file()
      folderOf(parent).kids.set(real(name), stored)
      parent.stored.mtime = stored.mtime
      return make(parent, name, stored, join(parent.path, name))
    },
    rename(old: FsNode, folder: FsNode, name: string) {
      const to = child(folder, name)
      if (to === old.stored) return
      if (to?.kids && !isEmpty(to)) throw new fs.ErrnoError(errors.notEmpty)
      store.move(
        { folder: folderOf(old.parent), name: real(old.name) },
        { folder: folderOf(folder), name: real(name) }
      )
      old.parent.known?.delete(old.name)
      old.name = name
      old.path = join(folder.path, name)
    },
    unlink(parent: FsNode, name: string) {
      store.remove(folderOf(parent), real(name))
      parent.known?.delete(name)
    },
    rmdir(parent: FsNode, name: string) {
      const stored = child(parent, name)
      if (stored?.kids && !isEmpty(stored)) {
        throw new fs.ErrnoError(errors.notEmpty)
      }
      store.remove(folderOf(parent), real(name))
      parent.known?.delete(name)
    },
    readdir: (node: FsNode) => [".", "..", ...store.names(folderOf(node))],
    symlink() {
      throw new fs.ErrnoError(errors.notAllowed)
    },
  }

  const fileOf = ({ node }: FsStream) => node.stored as FileNode
  const stream_ops = {
    read(
      stream: FsStream,
      to: Uint8Array,
      at: number,
      length: number,
      position: number
    ) {
      const part = to.subarray(at, at + length)
      const count = store.readAt(fileOf(stream), position, part)
      const use = stream.use as { position: number } | undefined
      if (use) use.position = Math.max(use.position, position + count)
      return count
    },
    write(
      stream: FsStream,
      from: Uint8Array,
      at: number,
      length: number,
      position: number
    ) {
      if (length > 0) {
        const part = from.subarray(at, at + length)
        store.writeAt(fileOf(stream), position, part)
      }
      return length
    },
    llseek(stream: FsStream, offset: number, whence: number) {
      let position = offset
      if (whence === 1) position += stream.position
      if (whence === 2 && !stream.node.stored.kids) {
        position += fileOf(stream).size
      }
      if (position < 0) throw new fs.ErrnoError(28)
      return position
    },
  }

  for (const top of tops) {
    store.makeFolder(top)
    let at = ""
    for (const name of top.split("/").slice(1)) {
      at += `/${name}`
      try {
        fs.mkdir(at)
      } catch {
        // It is there already.
      }
    }
    const type = { mount: () => make(null, "/", store.find(top)!, top) }
    fs.mount(type, { store }, top)
  }
}
