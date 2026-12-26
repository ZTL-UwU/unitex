import { heldBytes, writtenFiles } from "./limits.ts"

/** Reads a part of something that is not in memory. */
export interface Reader {
  (from: number, to: number): Uint8Array
  /** Gives its place back. Then nobody may read it any more. */
  free?: () => void
}
/** Where bytes go that nobody needs right now. */
export type Spill = (data: Uint8Array) => Reader

/** No space, or more than a document may write. */
export class StorageFull extends Error {
  override readonly name = "StorageFull"
}

/**
 * The bytes of a file. Snapshots share them with it, so the first `fixed` ones
 * never change: whoever writes there gets a copy.
 */
export class Content {
  /** Null while only `lazy` has them. Can be longer than the file. */
  data: Uint8Array | null
  lazy: Reader | null
  dirty: boolean
  fixed = 0
  used: number
  constructor(data: Uint8Array | null, lazy: Reader | null = null) {
    this.data = data
    this.lazy = lazy
    this.dirty = !lazy
    this.used = data?.length ?? 0
  }
}

export interface FolderNode {
  readonly kids: Map<string, Node>
  readonly ino: number
  mtime: number
  /** Whether the lower layer has a folder here, and which names it lost. */
  readonly isLower: boolean
  isListed: boolean
  readonly gone: Set<string>
}
export interface FileNode {
  readonly kids?: undefined
  readonly ino: number
  content: Content
  size: number
  mtime: number
  /** Another number after every change. A time can be the same twice. */
  stamp: number
  links: number
  /** Its path in the lower layer, which the other worker has as well. */
  from?: string | undefined
}
export type Node = FolderNode | FileNode

/** Files that are there from the start and never change: TeX Live. */
export interface LowerLayer {
  find(path: string): { size: number; read: Reader } | "folder" | null
  list(path: string): string[]
}

let nextIno = 1
let nextStamp = 1
export const now = () => performance.timeOrigin + performance.now()

/** Leaves the memory to others at once, and not at the next clean-up. */
export function release(data: Uint8Array) {
  const buffer = data.buffer as ArrayBuffer & { transfer?(size: number): void }
  if (data.byteLength === buffer.byteLength && data.byteLength > 0) {
    buffer.transfer?.(0)
  }
}

export const join = (folder: string, name: string) =>
  folder === "/" ? `/${name}` : `${folder}/${name}`

export function split(path: string): string[] {
  const names: string[] = []
  for (const name of path.split("/")) {
    if (name === "..") names.pop()
    else if (name && name !== ".") names.push(name)
  }
  return names
}

/**
 * The files of a worker. The core sees them through WASI and the engines through
 * Emscripten, so what one writes the other can read without a copy.
 *
 * Only what was used lately is in memory. A file of the lower layer is read again
 * when someone needs it, and a written one goes to `spill`.
 */
export class Store {
  readonly root = this.folder(true)
  readonly #lower: LowerLayer | null
  readonly #spill: Spill
  readonly #budget: number
  /** The contents in memory with their sizes, the latest used one last. */
  readonly #held = new Map<Content, number>()
  #total = 0
  #last: Content | null = null
  #window: { content: Content; at: number; data: Uint8Array } | null = null
  #files = 0
  /** Contents with a place in `spill`. */
  readonly #outside = new Set<Content>()
  /** What nobody needs any more. See `sweep`. */
  readonly #waste: Uint8Array[] = []

  constructor(
    spill: Spill,
    lower: LowerLayer | null = null,
    budget = heldBytes
  ) {
    this.#spill = spill
    this.#lower = lower
    this.#budget = budget
  }

  folder(isLower = false): FolderNode {
    return {
      ino: nextIno++,
      kids: new Map(),
      mtime: now(),
      isLower,
      isListed: false,
      gone: new Set(),
    }
  }

  #count() {
    if (this.#files >= writtenFiles) throw new StorageFull("Too many files")
    this.#files++
  }

  newFolder(): FolderNode {
    this.#count()
    return this.folder()
  }

  file(data: Uint8Array = new Uint8Array(0)): FileNode {
    this.#count()
    const content = new Content(data)
    const { length: size } = data
    if (size > 0) this.#touch(content)
    return {
      ino: nextIno++,
      content,
      size,
      mtime: now(),
      stamp: nextStamp++,
      links: 1,
    }
  }

  /** A folder's child, also if it was never asked for before. */
  child(folder: FolderNode, name: string, path: string): Node | null {
    const known = folder.kids.get(name)
    if (known) return known
    if (!folder.isLower || !this.#lower || folder.gone.has(name)) return null
    const at = join(path, name)
    const found = this.#lower.find(at)
    if (!found) return null
    const node: Node =
      found === "folder"
        ? this.folder(true)
        : {
            ino: nextIno++,
            content: new Content(null, found.read),
            size: found.size,
            // Any time will do, but it has to stay the same.
            mtime: 17e11,
            stamp: 0,
            links: 1,
            from: at,
          }
    folder.kids.set(name, node)
    return node
  }

  find(path: string): Node | null {
    let node: Node = this.root
    let at = "/"
    for (const name of split(path)) {
      if (!node.kids) return null
      const next = this.child(node, name, at)
      if (!next) return null
      node = next
      at = join(at, name)
    }
    return node
  }

  /** Where a path is or would be. Null if that folder is missing. */
  place(path: string): { folder: FolderNode; name: string; at: string } | null {
    const names = split(path)
    const name = names.pop()
    if (name === undefined) return null
    const at = `/${names.join("/")}`
    const folder = this.find(at)
    return folder?.kids ? { folder, name, at } : null
  }

  names(folder: FolderNode, path: string): string[] {
    if (folder.isLower && this.#lower && !folder.isListed) {
      for (const name of this.#lower.list(path)) this.child(folder, name, path)
      folder.isListed = true
    }
    return [...folder.kids.keys()]
  }

  makeFolder(path: string): FolderNode {
    let node: FolderNode = this.root
    let at = "/"
    for (const name of split(path)) {
      let next = this.child(node, name, at)
      if (!next) {
        next = this.newFolder()
        node.kids.set(name, next)
        node.mtime = now()
      }
      if (!next.kids) throw new Error(`Not a folder: ${path}`)
      node = next
      at = join(at, name)
    }
    return node
  }

  /** All files in a folder and in those below. */
  *files(path: string): Generator<[string, FileNode]> {
    const node = this.find(path)
    if (!node?.kids) return
    const visit = function* (
      { kids }: FolderNode,
      at: string
    ): Generator<[string, FileNode]> {
      for (const [name, kid] of kids) {
        if (kid.kids) yield* visit(kid, join(at, name))
        else yield [join(at, name), kid]
      }
    }
    yield* visit(node, path)
  }

  /** Writes a whole file. The store owns `data` from then on. */
  put(path: string, data: Uint8Array): FileNode {
    const names = split(path)
    const name = names.pop()!
    const at = `/${names.join("/")}`
    const folder = this.makeFolder(at)
    const old = this.child(folder, name, at)
    if (old && !old.kids) {
      this.set(old, data)
      return old
    }
    const file = this.file(data)
    folder.kids.set(name, file)
    folder.mtime = now()
    return file
  }

  set(file: FileNode, data: Uint8Array) {
    const { content } = file
    if (content.fixed === 0) this.#discard(content)
    file.content = new Content(data)
    file.size = data.length
    file.mtime = now()
    file.stamp = nextStamp++
    file.from = undefined
    if (data.length > 0) this.#touch(file.content)
  }

  /** Another name for the same file. */
  link(file: FileNode, path: string) {
    const { folder, name } = this.#placeFor(path)
    file.links++
    folder.kids.set(name, file)
    folder.mtime = now()
  }

  #placeFor(path: string) {
    const names = split(path)
    const name = names.pop()!
    return { folder: this.makeFolder(`/${names.join("/")}`), name }
  }

  remove(folder: FolderNode, name: string) {
    const node = folder.kids.get(name)
    if (node) this.#forget(node)
    folder.kids.delete(name)
    if (folder.isLower) folder.gone.add(name)
    folder.mtime = now()
  }

  #forget(node: Node) {
    if (node.kids) {
      for (const kid of node.kids.values()) this.#forget(kid)
      if (!node.isLower) this.#files--
    } else if (--node.links === 0 && !node.from) {
      this.#files--
      if (node.content.fixed === 0) this.#discard(node.content)
    }
  }

  removePath(path: string) {
    const place = this.place(path)
    if (place && this.child(place.folder, place.name, place.at)) {
      this.remove(place.folder, place.name)
    }
  }

  /** Moves a file or folder to a name that is free or has a file. */
  move(from: { folder: FolderNode; name: string }, to: typeof from) {
    const node = from.folder.kids.get(from.name)!
    from.folder.kids.delete(from.name)
    if (from.folder.isLower) from.folder.gone.add(from.name)
    from.folder.mtime = now()
    if (to.folder.kids.has(to.name)) this.remove(to.folder, to.name)
    to.folder.kids.set(to.name, node)
    to.folder.mtime = now()
  }

  read(path: string): Uint8Array | null {
    const node = this.find(path)
    return node && !node.kids ? this.bytes(node) : null
  }

  /** A file's bytes, which the store can take away or change later. */
  bytes({ content, size }: FileNode): Uint8Array {
    return size > 0
      ? this.bytesOf(content).subarray(0, size)
      : new Uint8Array(0)
  }

  bytesOf(content: Content): Uint8Array {
    if (!content.data) {
      content.data = content.lazy!(0, content.used || Infinity)
      content.used = content.data.length
    }
    this.#touch(content)
    return content.data
  }

  /** A file's bytes for someone else, who may keep them. */
  copy({ content, size }: FileNode): Uint8Array {
    if (size === 0) return new Uint8Array(0)
    return content.data ? content.data.slice(0, size) : content.lazy!(0, size)
  }

  readAt(file: FileNode, at: number, to: Uint8Array): number {
    const count = Math.min(to.length, Math.max(0, file.size - at))
    if (count <= 0) return 0
    const { content } = file
    // Of a large file that is not in memory only a part is read, with some more
    // after it.
    if (!content.data && file.size > 2 ** 20) {
      let part = this.#window
      if (
        part?.content !== content ||
        at < part.at ||
        at + count > part.at + part.data.length
      ) {
        if (part) release(part.data)
        const end = Math.min(file.size, at + Math.max(count, 2 ** 18))
        part = { content, at, data: content.lazy!(at, end) }
        this.#window = part
      }
      to.set(part.data.subarray(at - part.at, at - part.at + count))
      return count
    }
    to.set(this.bytes(file).subarray(at, at + count))
    return count
  }

  writeAt(file: FileNode, at: number, from: Uint8Array) {
    const end = Math.max(at + from.length, file.size)
    const content = this.#own(file, end, file.size, at < file.content.fixed)
    content.data!.set(from, at)
    file.size = content.used = end
    this.#touch(content)
  }

  truncate(file: FileNode, size: number) {
    const old = file.size
    const isFixed = size < file.content.fixed
    const content = this.#own(file, size, Math.min(size, old), isFixed)
    if (size < old) content.data!.fill(0, size, old)
    file.size = content.used = size
    if (content.data!.length > 0) this.#touch(content)
    else this.#drop(content)
  }

  /**
   * Bytes to write to, with room for `size` and the first `keep` of the old
   * ones. `isFixed` leaves the old ones as they are, because a snapshot has them.
   */
  #own(file: FileNode, size: number, keep: number, isFixed: boolean): Content {
    let { content } = file
    if (size > 2 ** 31) throw new StorageFull("The file is too large")
    const old = file.size > 0 ? this.bytesOf(content) : null
    if (isFixed || size > (old?.length ?? 0) || !content.data) {
      const room = isFixed ? size : Math.max(size, (old?.length ?? 0) * 2, 4096)
      const data = new Uint8Array(room)
      if (old) data.set(old.subarray(0, keep))
      if (isFixed) content = file.content = new Content(data)
      else {
        if (content.data) this.#waste.push(content.data)
        content.data = data
      }
    }
    content.dirty = true
    content.lazy?.free?.()
    content.lazy = null
    file.from = undefined
    file.mtime = now()
    file.stamp = nextStamp++
    return content
  }

  /** Marks bytes as used now, and lets go of those not used for longest. */
  #touch(content: Content) {
    const size = content.data!.length
    const before = this.#held.get(content)
    if (this.#last === content && before === size) return
    this.#total += size - (before ?? 0)
    this.#held.delete(content)
    this.#held.set(content, size)
    this.#last = content
    if (this.#total <= this.#budget) return
    for (const other of this.#held.keys()) {
      if (other === content) continue
      if (other.dirty) {
        try {
          other.lazy = this.#spill(other.data!.subarray(0, other.used))
        } catch (error) {
          // Better a little too much memory than an engine that stops.
          if (this.#total < 4 * this.#budget) continue
          throw error
        }
        this.#outside.add(other)
        other.dirty = false
      }
      this.#waste.push(other.data!)
      other.data = null
      this.#drop(other)
      if (this.#total <= this.#budget) break
    }
  }

  #drop(content: Content) {
    this.#total -= this.#held.get(content) ?? 0
    this.#held.delete(content)
    if (this.#last === content) this.#last = null
  }

  /** Nobody has these bytes any more. */
  #discard(content: Content) {
    this.#drop(content)
    content.lazy?.free?.()
    content.lazy = null
    this.#outside.delete(content)
    if (content.data) this.#waste.push(content.data)
    content.data = null
  }

  /** Frees what is no longer needed. Only between two calls, never inside. */
  sweep() {
    for (const data of this.#waste.splice(0)) release(data)
  }

  /**
   * Gives back the places in `spill` of what neither a file nor one of `others`
   * has. Snapshots share contents, so dropping one does not tell.
   */
  collect(others: Iterable<Content>) {
    const live = new Set(others)
    const visit = (folder: FolderNode) => {
      for (const kid of folder.kids.values()) {
        if (kid.kids) visit(kid)
        else live.add(kid.content)
      }
    }
    visit(this.root)
    for (const content of this.#held.keys()) {
      if (!live.has(content)) this.#discard(content)
    }
    for (const content of this.#outside) {
      if (content.dirty || !content.lazy?.free) this.#outside.delete(content)
      else if (!live.has(content)) this.#discard(content)
    }
  }
}
