import { fileBytes, heldBytes, writtenFiles } from "./limits.ts"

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
  /** Its path in the lower layer, if it is there, and which names it lost. */
  readonly lower: string | null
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

/** Whoever can have files open. They stay there until nobody has them. */
export interface Opener {
  openNodes(): Iterable<Node>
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
  readonly root = this.folder("/")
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
  #wasteBytes = 0
  #openers: WeakRef<Opener>[] = []
  /** Files without a name that were open when they lost it. */
  readonly #nameless = new Set<FileNode>()

  constructor(
    spill: Spill,
    lower: LowerLayer | null = null,
    budget = heldBytes
  ) {
    this.#spill = spill
    this.#lower = lower
    this.#budget = budget
  }

  /** It has to keep `opener` itself. */
  addOpener(opener: Opener) {
    const others = this.#openers.filter((ref) => ref.deref())
    this.#openers = [...others, new WeakRef(opener)]
  }

  isOpen(node: Node): boolean {
    return this.#openers.some((ref) => {
      for (const open of ref.deref()?.openNodes() ?? []) {
        if (open === node) return true
      }
      return false
    })
  }

  folder(lower: string | null = null): FolderNode {
    return {
      ino: nextIno++,
      kids: new Map(),
      mtime: now(),
      lower,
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
    const { length: size } = data
    this.#tidy()
    this.#makeRoom(null, size)
    this.#count()
    const content = new Content(data)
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
  child(folder: FolderNode, name: string): Node | null {
    const known = folder.kids.get(name)
    if (known) return known
    if (folder.lower === null || !this.#lower || folder.gone.has(name)) {
      return null
    }
    const at = join(folder.lower, name)
    const found = this.#lower.find(at)
    if (!found) return null
    const node: Node =
      found === "folder"
        ? this.folder(at)
        : {
            ino: nextIno++,
            content: new Content(null, found.read),
            size: found.size,
            // Match tooling/texlive/engine.mjs so luaotfload accepts the font caches.
            mtime: 1_772_323_200_000,
            stamp: 0,
            links: 1,
            from: at,
          }
    folder.kids.set(name, node)
    return node
  }

  find(path: string): Node | null {
    let node: Node = this.root
    for (const name of split(path)) {
      if (!node.kids) return null
      const next = this.child(node, name)
      if (!next) return null
      node = next
    }
    return node
  }

  /** Where a path is or would be. Null if that folder is missing. */
  place(path: string): { folder: FolderNode; name: string } | null {
    const names = split(path)
    const name = names.pop()
    if (name === undefined) return null
    const folder = this.find(`/${names.join("/")}`)
    return folder?.kids ? { folder, name } : null
  }

  names(folder: FolderNode): string[] {
    if (folder.lower !== null && this.#lower && !folder.isListed) {
      for (const name of this.#lower.list(folder.lower)) {
        this.child(folder, name)
      }
      folder.isListed = true
    }
    return [...folder.kids.keys()]
  }

  makeFolder(path: string): FolderNode {
    let node: FolderNode = this.root
    for (const name of split(path)) {
      let next = this.child(node, name)
      if (!next) {
        next = this.newFolder()
        node.kids.set(name, next)
        node.mtime = now()
      }
      if (!next.kids) throw new Error(`Not a folder: ${path}`)
      node = next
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
    const { folder, name } = this.#placeFor(path)
    const old = this.child(folder, name)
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
    this.#makeRoom(content.fixed === 0 ? content : null, data.length)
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
    this.#lose(folder, name)
    folder.mtime = now()
  }

  /** The lower layer still has it, but it has to be gone. */
  #lose(folder: FolderNode, name: string) {
    if (folder.lower === null) return
    if (this.#lower?.find(join(folder.lower, name))) folder.gone.add(name)
  }

  #forget(node: Node) {
    if (node.kids) {
      for (const kid of node.kids.values()) this.#forget(kid)
      if (node.lower === null) this.#files--
    } else if (--node.links === 0 && !node.from) {
      this.#files--
      if (this.isOpen(node)) this.#nameless.add(node)
      else if (node.content.fixed === 0) this.#discard(node.content)
    }
  }

  removePath(path: string) {
    const place = this.place(path)
    if (place && this.child(place.folder, place.name)) {
      this.remove(place.folder, place.name)
    }
  }

  /** Moves a file or folder to a name that is free or has a file. */
  move(from: { folder: FolderNode; name: string }, to: typeof from) {
    const node = from.folder.kids.get(from.name)!
    from.folder.kids.delete(from.name)
    this.#lose(from.folder, from.name)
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
      this.#makeRoom(content, content.used, true)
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
    this.#tidy()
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

  /** If there is no space for it, everything stays as it was. */
  writeAt(file: FileNode, at: number, from: Uint8Array) {
    this.#tidy()
    const end = Math.max(at + from.length, file.size)
    const content = this.#own(file, end, file.size, at < file.content.fixed)
    content.data!.set(from, at)
    file.size = content.used = end
    this.#touch(content)
  }

  truncate(file: FileNode, size: number) {
    this.#tidy()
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
    if (size > fileBytes) throw new StorageFull("The file is too large")
    const old = file.size > 0 ? this.bytesOf(content) : null
    if (isFixed || size > (old?.length ?? 0) || !content.data) {
      const more = Math.min((old?.length ?? 0) * 2, fileBytes)
      const room = isFixed ? size : Math.max(size, more, 4096)
      this.#makeRoom(isFixed ? null : content, room)
      const data = new Uint8Array(room)
      if (old) data.set(old.subarray(0, keep))
      if (isFixed) content = file.content = new Content(data)
      else {
        this.#throwAway(content.data)
        content.data = data
      }
    }
    content.dirty = true
    if (this.#window?.content === content) this.#window = null
    content.lazy?.free?.()
    content.lazy = null
    file.from = undefined
    file.mtime = now()
    file.stamp = nextStamp++
    return content
  }

  /** Marks bytes as used now. */
  #touch(content: Content) {
    const size = content.data!.length
    const before = this.#held.get(content)
    if (this.#last === content && before === size) return
    this.#total += size - (before ?? 0)
    this.#held.delete(content)
    this.#held.set(content, size)
    this.#last = content
  }

  /**
   * Lets go of the bytes not used for longest, until `size` of them fit beside the
   * others for `content`, which can be new. Throws if a document has written more
   * than there is space for, unless it `must` go on.
   */
  #makeRoom(content: Content | null, size: number, must = false) {
    const own = content ? (this.#held.get(content) ?? 0) : 0
    const total = () => this.#total - own + size
    /** Of those that did not fit, the smallest. */
    let refused = Infinity
    for (const [other] of this.#held) {
      if (total() <= this.#budget) return
      if (other === content || (other.dirty && other.used >= refused)) continue
      if (other.dirty) {
        try {
          other.lazy = this.#spill(other.data!.subarray(0, other.used))
        } catch (error) {
          if (!(error instanceof StorageFull)) throw error
          refused = other.used
          continue
        }
        this.#outside.add(other)
        other.dirty = false
      }
      this.#throwAway(other.data)
      other.data = null
      this.#drop(other)
    }
    // Better a little too much memory than an engine that stops.
    if (must || refused === Infinity || total() < 4 * this.#budget) return
    throw new StorageFull("No space left")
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
    this.#throwAway(content.data)
    content.data = null
  }

  #throwAway(data: Uint8Array | null) {
    if (!data) return
    this.#waste.push(data)
    this.#wasteBytes += data.length
  }

  /** Frees what is no longer needed. Never while someone may still read it. */
  sweep() {
    for (const data of this.#waste.splice(0)) release(data)
    this.#wasteBytes = 0
    for (const file of this.#nameless) {
      if (this.isOpen(file)) continue
      this.#nameless.delete(file)
      if (file.content.fixed === 0) this.#discard(file.content)
    }
  }

  /**
   * The same in the middle of an engine's work, before it reads or writes: then
   * nobody has bytes of the store.
   */
  #tidy() {
    if (this.#wasteBytes > this.#budget) this.sweep()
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
    for (const { content } of this.#nameless) live.add(content)
    for (const content of this.#held.keys()) {
      if (!live.has(content)) this.#discard(content)
    }
    for (const content of this.#outside) {
      if (content.dirty || !content.lazy?.free) this.#outside.delete(content)
      else if (!live.has(content)) this.#discard(content)
    }
  }
}
