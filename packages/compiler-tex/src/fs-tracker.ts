import type { EmscriptenFS, EmscriptenNode, SourceVersion } from "./types.ts"

export interface TrackedFileEntry {
  readonly node: EmscriptenNode
  readonly parent: EmscriptenNode
  readonly name: string
  /**
   * Immutable byte chunks whose concatenation is the exact file content.
   * Append-only writes (`.aux`, `.log`, `.pdf`, `.toc`) share all prior chunks
   * by reference and allocate only the newly appended bytes.
   */
  readonly chunks: readonly Uint8Array[]
  readonly byteLength: number
}

export interface TrackedDirEntry {
  readonly node: EmscriptenNode
  readonly parent: EmscriptenNode
  readonly name: string
}

export interface FsSnapshot {
  readonly files: ReadonlyMap<string, TrackedFileEntry>
  readonly detached: ReadonlyMap<EmscriptenNode, Uint8Array>
  readonly removed: ReadonlySet<string>
  readonly dirs: ReadonlyMap<string, TrackedDirEntry>
}

interface LiveNodeState {
  node: EmscriptenNode
  /** Chunks captured up to `committedLength`; invalidated if a non-append write occurs. */
  chunks: Uint8Array[]
  committedLength: number
  appendOnly: boolean
  version: number
  cachedVersion: number
  cachedChunks: readonly Uint8Array[] | null
  cachedLength: number
}

type Sources = ReadonlyMap<string, SourceVersion>
/** The folders that an engine with these files has. */
export type FoldersOf = (sources: Sources) => Iterable<string>

/** The folders that these files are in. */
export const parentsOf = (sources: Iterable<readonly [string, unknown]>) => {
  const folders = new Set<string>()
  for (let [path] of sources)
    for (;;) {
      path = path.slice(0, path.lastIndexOf("/"))
      if (!path || folders.has(path)) break
      folders.add(path)
    }
  return folders
}

/**
 * Tracks mutable MEMFS files and directories with chunked copy-on-write byte
 * sharing across snapshots and original-FSNode identity preservation on restore.
 *
 * Registered editable sources are excluded from checkpoint file rollback
 * because their versions are controlled explicitly by the host's `sources` map.
 */
export class FsTracker {
  private readonly fs: EmscriptenFS
  private readonly isSource: (path: string) => boolean
  private readonly isIgnored: (path: string) => boolean

  /** Every mutable file currently present in MEMFS that has been opened/mutated. */
  private readonly liveFiles = new Map<string, LiveNodeState>()
  /** Original contents of pre-existing files before their first mutation. */
  private readonly originalFiles = new Map<string, TrackedFileEntry>()
  /** Directories created after tracker attachment. */
  private readonly originalDirs = new Map<string, TrackedDirEntry>()
  private readonly liveDirs = new Map<string, TrackedDirEntry>()

  /** Refcount of unique immutable `Uint8Array` chunks retained by live snapshots. */
  private readonly blobRefs = new Map<Uint8Array, number>()
  private totalBlobBytes = 0
  /** Bytes of the host that a file has without a copy, until a run writes to it. */
  private readonly shared = new WeakSet<Uint8Array>()
  /** Every path that has been a source. */
  private readonly installed = new Set<string>()
  /** Every path that has been a file or a folder at any time: see `isMixed`. */
  private readonly wereFiles = new Set<string>()
  private readonly wereFolders = new Set<string>()
  private hasBoth = false
  /** The last answer of `isMixed`, which a search asks for each checkpoint. */
  private mixed?: { sources: Sources; names: number; answer: boolean }
  private readonly foldersOf: FoldersOf

  private readonly origOpen: EmscriptenFS["open"]
  private readonly origWrite: EmscriptenFS["write"]
  private readonly origDoTruncate: EmscriptenFS["doTruncate"]
  private readonly origUnlink: EmscriptenFS["unlink"]
  private readonly origRename: EmscriptenFS["rename"]
  private readonly origMkdir: EmscriptenFS["mkdir"]
  private readonly origRmdir: EmscriptenFS["rmdir"]

  constructor(
    fs: EmscriptenFS,
    options?: {
      isSource?: (path: string) => boolean
      isIgnored?: (path: string) => boolean
      shared?: Iterable<Uint8Array>
      /** What is there from the start. */
      sources?: Sources
      foldersOf?: FoldersOf
    }
  ) {
    this.fs = fs
    this.foldersOf = options?.foldersOf ?? parentsOf
    const { sources = new Map() } = options ?? {}
    for (const path of sources.keys()) this.noteFile(path)
    for (const path of this.foldersOf(sources)) this.noteFolder(path)
    for (const bytes of options?.shared ?? []) this.shared.add(bytes)
    this.isSource = options?.isSource ?? (() => false)
    this.isIgnored =
      options?.isIgnored ??
      ((path) =>
        path.startsWith("/texmf-dist/") ||
        path === "/texmf-dist" ||
        path.startsWith("/usr/") ||
        path.startsWith("/dev/") ||
        path.startsWith("/proc/"))

    this.origOpen = fs.open
    this.origWrite = fs.write
    this.origDoTruncate = fs.doTruncate
    this.origUnlink = fs.unlink
    this.origRename = fs.rename
    this.origMkdir = fs.mkdir
    this.origRmdir = fs.rmdir

    this.installHooks()
  }

  private noteFile(path: string): void {
    this.wereFiles.add(path)
    this.hasBoth ||= this.wereFolders.has(path)
  }

  private noteFolder(path: string): void {
    this.wereFolders.add(path)
    this.hasBoth ||= this.wereFiles.has(path)
  }

  /**
   * Whether a name has been a file and a folder, or would be both with these
   * sources. Snapshots cannot tell which one it was, so there is no way back to
   * any of them.
   */
  isMixed(sources: Sources): boolean {
    if (this.hasBoth) return true
    // Nothing is ever taken out of these.
    const names = this.wereFiles.size + this.wereFolders.size
    if (this.mixed?.sources !== sources || this.mixed.names !== names) {
      const answer =
        [...sources.keys()].some((path) => this.wereFolders.has(path)) ||
        [...this.foldersOf(sources)].some((path) => this.wereFiles.has(path))
      this.mixed = { sources, names, answer }
    }
    return this.mixed.answer
  }

  private isTrackedPath(path: string): boolean {
    return !this.isIgnored(path) && !this.isSource(path)
  }

  private copyNodeBytes(node: EmscriptenNode): Uint8Array {
    const raw = node.contents
    if (raw instanceof Uint8Array) {
      return raw.slice(0, node.usedBytes ?? raw.length)
    }
    return new Uint8Array(0)
  }

  private recordPreMutation(path: string): void {
    if (!this.isTrackedPath(path)) return
    if (this.liveFiles.has(path) || this.originalFiles.has(path)) return
    try {
      const info = this.fs.analyzePath(path)
      if (
        this.liveFiles.has(info.path) ||
        this.originalFiles.has(info.path) ||
        !this.isTrackedPath(info.path)
      )
        return
      if (info.exists && this.fs.isFile(info.object.mode)) {
        const bytes = this.copyNodeBytes(info.object)
        this.originalFiles.set(info.path, {
          node: info.object,
          parent: info.object.parent,
          name: info.object.name,
          chunks: bytes.byteLength > 0 ? [bytes] : [],
          byteLength: bytes.byteLength,
        })
      }
    } catch {
      // Path may not exist yet or be invalid; open/unlink will handle it.
    }
  }

  private touchFile(
    path: string,
    node: EmscriptenNode,
    appendAt?: number
  ): void {
    if (!this.isTrackedPath(path) || !this.fs.isFile(node.mode)) return
    const existing = this.liveFiles.get(path)
    if (existing && existing.node === node) {
      existing.version++
      if (appendAt === undefined || appendAt < existing.committedLength) {
        existing.appendOnly = false
      }
    } else {
      this.liveFiles.set(path, {
        node,
        chunks: [],
        committedLength: 0,
        appendOnly: false,
        version: 1,
        cachedVersion: 0,
        cachedChunks: null,
        cachedLength: 0,
      })
    }
  }

  private installHooks(): void {
    const fs = this.fs
    const recordPreMutation = (path: string) => this.recordPreMutation(path)
    const touchFile = (path: string, node: EmscriptenNode, appendAt?: number) =>
      this.touchFile(path, node, appendAt)
    const isTrackedPath = (path: string) => this.isTrackedPath(path)
    const liveFiles = this.liveFiles
    const liveDirs = this.liveDirs
    const originalDirs = this.originalDirs
    const shared = this.shared
    const origOpen = this.origOpen
    const origWrite = this.origWrite
    const origDoTruncate = this.origDoTruncate
    const origUnlink = this.origUnlink
    const origRename = this.origRename
    const origMkdir = this.origMkdir
    const origRmdir = this.origRmdir

    const noteFile = (path: string) => this.noteFile(path)
    const noteFolder = (path: string) => this.noteFolder(path)
    const own = (path: string) => {
      const { object } = fs.analyzePath(path)
      if (object?.contents instanceof Uint8Array && shared.has(object.contents))
        object.contents = object.contents.slice()
    }
    function linked(node: EmscriptenNode) {
      return (
        (node.parent?.contents as Record<string, EmscriptenNode> | undefined)?.[
          node.name
        ] === node
      )
    }
    fs.open = function (path, flags, mode) {
      const writable =
        typeof flags === "string"
          ? flags !== "r" && flags !== "rb"
          : (flags & 3) !== 0 || (flags & 64) !== 0 || (flags & 512) !== 0
      const truncating =
        typeof flags === "string" ? flags.startsWith("w") : (flags & 512) !== 0
      if (writable && typeof path === "string") {
        recordPreMutation(path)
        own(path)
      }
      const stream = origOpen.call(this, path, flags, mode)
      if (writable && fs.isFile(stream.node.mode)) noteFile(stream.path)
      if (writable && fs.isFile(stream.node.mode)) {
        const existing = liveFiles.get(stream.path)
        if (!existing || existing.node !== stream.node || truncating) {
          touchFile(stream.path, stream.node)
        }
      }
      return stream
    }

    fs.write = function (stream, buffer, offset, length, position, canOwn) {
      const prevUsed = stream.node.usedBytes ?? 0
      const count = origWrite.call(
        this,
        stream,
        buffer,
        offset,
        length,
        position,
        canOwn
      )
      if (count > 0 && fs.isFile(stream.node.mode) && linked(stream.node)) {
        const writeStart = position ?? stream.position - count
        // Pure append if write starts at or after previous file end.
        touchFile(
          fs.getPath(stream.node),
          stream.node,
          writeStart >= prevUsed ? writeStart : undefined
        )
      }
      return count
    }

    fs.doTruncate = function (stream, node, length) {
      const path = fs.getPath(node)
      recordPreMutation(path)
      const result = origDoTruncate.call(this, stream, node, length)
      if (linked(node)) touchFile(path, node)
      return result
    }

    fs.unlink = function (path) {
      recordPreMutation(path)
      let canonical = path
      try {
        canonical = fs.analyzePath(path).path
      } catch {
        // Let origUnlink throw the proper ErrnoError.
      }
      origUnlink.call(this, path)
      liveFiles.delete(canonical)
    }

    fs.rename = function (oldPath, newPath) {
      const src = fs.analyzePath(oldPath)
      if (src.exists && fs.isDir(src.object.mode))
        throw new Error("Checkpointing does not support directory rename")
      recordPreMutation(oldPath)
      recordPreMutation(newPath)
      const fromCanon = src.path
      origRename.call(this, oldPath, newPath)
      const toCanon = fs.analyzePath(newPath).path
      noteFile(toCanon)
      const moved = liveFiles.get(fromCanon)
      liveFiles.delete(fromCanon)
      if (moved) {
        moved.version++
        moved.appendOnly = false
        liveFiles.set(toCanon, moved)
      } else {
        try {
          const info = fs.analyzePath(toCanon)
          if (info.exists && fs.isFile(info.object.mode)) {
            touchFile(info.path, info.object)
          }
        } catch {
          // Ignore.
        }
      }
    }

    fs.mkdir = function (path, mode) {
      const node = origMkdir.call(this, path, mode)
      const canonical = fs.getPath(node)
      noteFolder(canonical)
      if (isTrackedPath(canonical)) {
        liveDirs.set(canonical, {
          node,
          parent: node.parent,
          name: node.name,
        })
      }
      return node
    }

    fs.rmdir = function (path) {
      let canonical = path
      try {
        canonical = fs.analyzePath(path).path
      } catch {
        // Let origRmdir throw.
      }
      const before = fs.analyzePath(path)
      origRmdir.call(this, path)
      if (
        !liveDirs.has(canonical) &&
        isTrackedPath(canonical) &&
        !originalDirs.has(canonical)
      ) {
        const node = before.object
        originalDirs.set(canonical, {
          node,
          parent: node.parent,
          name: node.name,
        })
      }
      liveDirs.delete(canonical)
    }
  }

  /** Removes hooks and restores original FS methods. */
  dispose(): void {
    this.fs.open = this.origOpen
    this.fs.write = this.origWrite
    this.fs.doTruncate = this.origDoTruncate
    this.fs.unlink = this.origUnlink
    this.fs.rename = this.origRename
    this.fs.mkdir = this.origMkdir
    this.fs.rmdir = this.origRmdir
  }

  /** Total unique bytes held by all retained snapshots (plus pre-mutation baselines). */
  get retainedBytes(): number {
    let originalBytes = 0
    for (const entry of this.originalFiles.values()) {
      originalBytes += entry.byteLength
    }
    // Conservatively reserve the live cache even when the last owning
    // checkpoint is evicted or a pending capture fails.
    for (const state of this.liveFiles.values())
      originalBytes += state.cachedLength + state.chunks.length * 8 + 192
    return this.totalBlobBytes + originalBytes
  }

  private retainChunks(chunks: readonly Uint8Array[]): void {
    for (const chunk of chunks) {
      const prev = this.blobRefs.get(chunk) ?? 0
      if (prev === 0) this.totalBlobBytes += chunk.byteLength
      this.blobRefs.set(chunk, prev + 1)
    }
  }

  private releaseChunks(chunks: readonly Uint8Array[]): void {
    for (const chunk of chunks) {
      const prev = this.blobRefs.get(chunk) ?? 0
      if (prev <= 1) {
        if (prev === 1) this.totalBlobBytes -= chunk.byteLength
        this.blobRefs.delete(chunk)
      } else {
        this.blobRefs.set(chunk, prev - 1)
      }
    }
  }

  /** Takes a chunked copy-on-write snapshot of all tracked mutable files and dirs. */
  save(): FsSnapshot {
    const files = new Map<string, TrackedFileEntry>()
    for (const [path, state] of this.liveFiles) {
      let chunks = state.cachedChunks
      let byteLength = state.cachedLength
      if (chunks === null || state.cachedVersion !== state.version) {
        const raw = state.node.contents
        const used =
          raw instanceof Uint8Array ? (state.node.usedBytes ?? raw.length) : 0
        if (
          state.appendOnly &&
          raw instanceof Uint8Array &&
          used >= state.committedLength
        ) {
          if (used > state.committedLength) {
            const tail = raw.slice(state.committedLength, used)
            state.chunks = [...state.chunks, tail]
            state.committedLength = used
          }
          chunks = state.chunks
          byteLength = used
        } else {
          const full =
            raw instanceof Uint8Array && used > 0
              ? raw.slice(0, used)
              : new Uint8Array(0)
          state.chunks = full.byteLength > 0 ? [full] : []
          state.committedLength = full.byteLength
          state.appendOnly = true
          chunks = state.chunks
          byteLength = full.byteLength
        }
        state.cachedChunks = chunks
        state.cachedLength = byteLength
        state.cachedVersion = state.version
      }
      this.retainChunks(chunks)
      files.set(path, {
        node: state.node,
        parent: state.node.parent,
        name: state.node.name,
        chunks,
        byteLength,
      })
    }
    const dirs = new Map<string, TrackedDirEntry>(this.liveDirs)
    const removed = new Set<string>()
    for (const path of this.originalFiles.keys()) {
      if (!files.has(path) && !this.fs.analyzePath(path).exists)
        removed.add(path)
    }
    for (const path of this.originalDirs.keys())
      if (!this.fs.analyzePath(path).exists) removed.add(path)
    const detached = new Map<EmscriptenNode, Uint8Array>()
    for (const stream of this.fs.streams) {
      if (
        !stream ||
        !this.isTrackedPath(stream.path) ||
        !this.fs.isFile(stream.node.mode)
      )
        continue
      const node = stream.node
      if (
        (node.parent.contents as Record<string, EmscriptenNode>)[node.name] !==
          node &&
        !detached.has(node)
      ) {
        const bytes = this.copyNodeBytes(node)
        detached.set(node, bytes)
        this.retainChunks([bytes])
      }
    }
    return { files, dirs, removed, detached }
  }

  /** Releases refcounts for a snapshot that is being freed or thinned. */
  release(snapshot: FsSnapshot): void {
    this.releaseChunks([...snapshot.detached.values()])
    for (const entry of snapshot.files.values()) {
      this.releaseChunks(entry.chunks)
    }
  }

  private materializeEntry(entry: TrackedFileEntry): Uint8Array {
    if (entry.byteLength === 0) return new Uint8Array(0)
    if (entry.chunks.length === 1) return entry.chunks[0]!.slice()
    const out = new Uint8Array(entry.byteLength)
    let off = 0
    for (const chunk of entry.chunks) {
      out.set(chunk, off)
      off += chunk.byteLength
    }
    return out
  }

  private attachNode(
    node: EmscriptenNode,
    parent: EmscriptenNode,
    name: string
  ): void {
    const table = parent.contents as Record<string, EmscriptenNode> | undefined
    if (!table) {
      throw new Error(`Parent directory for ${name} is not a MEMFS directory`)
    }
    const current = table[name]
    if (current === node) return
    if (current) {
      this.fs.hashRemoveNode?.(current)
      delete table[name]
    }
    node.parent = parent
    node.name = name
    table[name] = node
    this.fs.hashAddNode?.(node)
  }

  private detachNode(path: string, node: EmscriptenNode): void {
    const parent = node.parent
    const table = parent?.contents as Record<string, EmscriptenNode> | undefined
    if (table && table[node.name] === node) {
      this.fs.hashRemoveNode?.(node)
      delete table[node.name]
      return
    }
    try {
      const info = this.fs.analyzePath(path)
      if (info.exists) {
        if (this.fs.isDir(info.object.mode)) this.origRmdir.call(this.fs, path)
        else this.origUnlink.call(this.fs, path)
      }
    } catch {
      // Already absent.
    }
  }

  /**
   * Restores mutable files and directories to `snapshot`, preserving original
   * MEMFS `FSNode` identities so restored open `FSStream`s stay attached.
   */
  restore(snapshot: FsSnapshot): void {
    // Detach every moved node under its old hash key before mutating any
    // parent/name pair. Otherwise a swap can remove the wrong name entry.
    for (const [path, state] of this.liveFiles) {
      if (snapshot.files.get(path)?.node !== state.node) {
        this.detachNode(path, state.node)
        this.liveFiles.delete(path)
      }
    }
    const dirs = new Map(snapshot.dirs)
    for (const [path, entry] of this.originalDirs) {
      if (!dirs.has(path) && !snapshot.removed.has(path)) dirs.set(path, entry)
    }
    for (const [path, entry] of this.liveDirs) {
      if (dirs.get(path)?.node !== entry.node) {
        this.detachNode(path, entry.node)
        this.liveDirs.delete(path)
      }
    }
    for (const [path, entry] of dirs) {
      this.attachNode(entry.node, entry.parent, entry.name)
      this.liveDirs.set(path, entry)
    }
    for (const [node, bytes] of snapshot.detached) {
      node.contents = bytes.slice()
      node.usedBytes = bytes.length
    }
    // A pre-existing file absent from the tracked map was either still
    // untouched or explicitly removed. A later unlink must not conflate them.
    for (const [path, orig] of this.originalFiles) {
      if (snapshot.files.has(path)) continue
      if (snapshot.removed.has(path)) {
        const info = this.fs.analyzePath(path)
        if (info.exists) this.detachNode(path, info.object)
      } else {
        this.attachNode(orig.node, orig.parent, orig.name)
        const bytes = this.materializeEntry(orig)
        orig.node.contents = bytes
        orig.node.usedBytes = bytes.length
      }
    }

    // 3. Restore every file in the target snapshot (re-attaching original FSNode).
    for (const [path, entry] of snapshot.files) {
      this.attachNode(entry.node, entry.parent, entry.name)
      const existing = this.liveFiles.get(path)
      if (
        existing?.node === entry.node &&
        existing.cachedVersion === existing.version &&
        existing.cachedChunks === entry.chunks
      )
        continue
      const bytes = this.materializeEntry(entry)
      entry.node.contents = bytes
      entry.node.usedBytes = bytes.length
      if (existing && existing.node === entry.node) {
        existing.chunks = [...entry.chunks]
        existing.committedLength = entry.byteLength
        existing.appendOnly = true
        existing.version++
        existing.cachedVersion = existing.version
        existing.cachedChunks = entry.chunks
        existing.cachedLength = entry.byteLength
      } else {
        this.liveFiles.set(path, {
          node: entry.node,
          chunks: [...entry.chunks],
          committedLength: entry.byteLength,
          appendOnly: true,
          version: 1,
          cachedVersion: 1,
          cachedChunks: entry.chunks,
          cachedLength: entry.byteLength,
        })
      }
    }
  }

  /**
   * Keeps mounted MEMFS bytes consistent with updated registered source
   * versions (for any Lua or non-line reader), preserving the existing FSNode
   * in place when present. With `keeps`, byte inputs are put back that a run
   * has changed, or that came after the checkpoint. It names those that the run
   * has written before the checkpoint, which stay as they were then.
   */
  syncSources(
    sources: Map<string, SourceVersion>,
    nextSources: ReadonlyMap<string, SourceVersion>,
    recover = false,
    keeps?: (path: string) => boolean
  ): void {
    // An older checkpoint brings back what was deleted at any time after it.
    for (const path of sources.keys()) this.installed.add(path)
    for (const path of nextSources.keys()) this.noteFile(path)
    for (const path of [...(keeps ? this.installed : sources.keys())]) {
      if (nextSources.has(path)) continue
      if (!keeps?.(path) && this.fs.analyzePath(path).exists) {
        if (this.liveFiles.has(path)) this.fs.unlink(path)
        else this.origUnlink.call(this.fs, path)
      }
      sources.delete(path)
    }
    for (const [path, next] of nextSources) {
      const prev = sources.get(path)
      sources.set(path, next)
      if (keeps?.(path)) continue
      // The run could change such a file.
      const isTracked = this.liveFiles.has(path) || this.originalFiles.has(path)
      if (next.byteInput && !isTracked) {
        this.install(path, next.bytes)
        continue
      }
      const info = this.fs.analyzePath(path)
      const isThere = info.exists && !next.byteInput
      if (!recover && prev === next && (!keeps || isThere)) continue
      if (!isTracked && info.exists && this.fs.isFile(info.object.mode)) {
        info.object.contents = next.bytes.slice()
        info.object.usedBytes = next.bytes.length
      } else {
        const dir = path.slice(0, path.lastIndexOf("/"))
        if (dir) this.fs.mkdirTree(dir)
        this.fs.writeFile(path, next.bytes)
      }
    }
  }

  /** A file that no run has written needs no copy, in no checkpoint either. */
  private install(path: string, bytes: Uint8Array) {
    let { object } = this.fs.analyzePath(path)
    if (object?.contents === bytes) return
    if (!object) {
      this.fs.mkdirTree(path.slice(0, path.lastIndexOf("/")) || "/")
      this.fs.writeFile(path, new Uint8Array(0))
      this.liveFiles.delete(path)
      object = this.fs.analyzePath(path).object
    }
    this.shared.add(bytes)
    object.contents = bytes
    object.usedBytes = bytes.length
  }
}
