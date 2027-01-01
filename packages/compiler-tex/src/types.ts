import type { LuaChunk } from "./lua/policy.ts"

export type CheckpointId = number

export type CheckpointKind =
  "base" | "page" | "paragraph" | "line" | "tick" | "cursor"

/** Control sequence spelling or unsigned numeric slot (tables/fonts >= 0x80000000). */
export type StateKey = string | number

/** A complete project map includes every immutable input version. An absent
 * key denotes a missing file. Byte inputs are installed in MEMFS only. */
export interface SourceVersion {
  readonly byteInput?: boolean
  readonly bytes: Uint8Array
  readonly starts: readonly number[]
}

export interface SavedStream {
  readonly s: EmscriptenStream
  readonly fd: number
  readonly flags: number
  readonly path: string
  readonly file?: SourceVersion
  readonly line?: number
  readonly position?: number
}

export interface WriteEvent {
  readonly path: string
  readonly generation: number
  readonly truncate?: boolean
  readonly at?: number
  readonly bytes?: Uint8Array
}

export interface PageBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PageLink {
  readonly box: PageBox
  readonly to: { readonly destination: string } | { readonly url: string }
}

export interface PageDestination {
  readonly name: string
  readonly x: number
  readonly y: number
}

export interface CallbackEvent {
  readonly name: string
  readonly type: number
}

/** A link that a preview can't follow, such as one to the next page. */
interface UnfollowedLink {
  readonly box: PageLink["box"]
  readonly action: string
}

export interface PageEvent {
  readonly auxLines?: readonly { level: number; key: number; path: string }[]
  readonly reads?: readonly string[]
  readonly close?: {
    readonly errors?: number
    readonly risks: number
    readonly keys: readonly StateKey[]
  }
  readonly number: number
  readonly bytes?: Uint8Array
  readonly tag?: number
  readonly missing: readonly string[]
  readonly callbacks: readonly CallbackEvent[]
  readonly links: readonly PageLink[]
  readonly destinations: readonly PageDestination[]
  readonly unfollowed?: readonly UnfollowedLink[]
  readonly unsupported: readonly string[]
  readonly writes: readonly WriteEvent[]
}

export interface ParagraphEvent {
  readonly tag: number
  readonly bytes: Uint8Array
}

export interface RecordRow {
  readonly key: StateKey
  readonly flags: number
  readonly lo: number
  readonly hi: number
}

export interface RecordStream {
  readonly stream: number
  readonly path: string
  readonly readAt?: number
}

export interface RecordDigest {
  readonly key: StateKey
  readonly flags: number
  readonly lo: number
  readonly hi: number
}

export interface RecordEvent {
  readonly auxLines?: PageEvent["auxLines"]
  readonly pdfFinal?: RecordDigest
  readonly errors?: number
  readonly risks: number
  readonly streams: readonly RecordStream[]
  readonly rows?: readonly RecordRow[]
  readonly boundary?: RecordDigest
  readonly links?: RecordDigest
}

export interface StepResult {
  readonly reason: string
  readonly reasons: readonly string[]
  readonly status?: number
  readonly writes?: readonly WriteEvent[]
  readonly tail?: Omit<PageEvent, "number" | "writes">
}

export interface HostSavedState {
  readonly auxLines?: readonly { level: number; key: number; path: string }[]
  readonly streams: readonly (SavedStream | null)[]
  readonly files: {
    readonly reads?: readonly string[]
    readonly generation: Map<string, number>
    readonly writes: readonly WriteEvent[]
  }
  readonly page: {
    readonly missing: readonly string[]
    readonly callbacks: readonly CallbackEvent[]
    readonly links: readonly PageLink[]
    readonly destinations: readonly PageDestination[]
    readonly unfollowed?: PageEvent["unfollowed"]
    readonly unsupported: readonly string[]
    readonly bytes?: Uint8Array
    readonly tag?: number
  }
  readonly stack: number
}

export interface LiveEngineApi {
  step(args?: string[]): StepResult
  save(): HostSavedState
  restore(state: HostSavedState): void
}

export interface EmscriptenNode {
  id: number
  name: string
  mode: number
  parent: EmscriptenNode
  contents?: Uint8Array | Record<string, EmscriptenNode>
  usedBytes?: number
  name_next?: EmscriptenNode | null
  mount?: { type?: unknown }
}

export interface EmscriptenStream {
  fd: number | null
  flags: number
  path: string
  position: number
  node: EmscriptenNode
  /** A line that is not printed yet, because it has not ended. */
  tty?: { output: number[] }
}

export interface EmscriptenFS {
  stat?(path: string, ...args: unknown[]): unknown
  read?(
    stream: EmscriptenStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position?: number
  ): number
  streams: (EmscriptenStream | null)[]
  open(path: string, flags: string | number, mode?: number): EmscriptenStream
  close(stream: EmscriptenStream): void
  write(
    stream: EmscriptenStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position?: number,
    canOwn?: boolean
  ): number
  doTruncate(
    stream: EmscriptenStream | null,
    node: EmscriptenNode,
    length: number
  ): number
  unlink(path: string): void
  rename(oldPath: string, newPath: string): void
  mkdir(path: string, mode?: number): EmscriptenNode
  mkdirTree(path: string, mode?: number): void
  rmdir(path: string): void
  chdir(path: string): void
  readFile(path: string): Uint8Array
  writeFile(path: string, data: Uint8Array | string): void
  getPath(node: EmscriptenNode): string
  isFile(mode: number): boolean
  isDir(mode: number): boolean
  analyzePath(path: string): {
    exists: boolean
    path: string
    object: EmscriptenNode
    parentExists: boolean
    parentPath: string
    parentObject: EmscriptenNode
    name: string
  }
  hashAddNode?(node: EmscriptenNode): void
  hashRemoveNode?(node: EmscriptenNode): void
}

export interface LiveModule {
  HEAPU8: Uint8Array
  FS: EmscriptenFS
  ENV: Record<string, string>
  recording?: boolean
  tick?: () => number
  event?: (
    kind: number,
    p: number,
    n: number,
    a: number,
    b: number,
    c: number,
    d: number
  ) => void
  sourceLine?: (
    fd: number,
    p: number,
    capacity: number,
    reading: number
  ) => number
  stackSave(): number
  stackRestore(sp: number): void
  markBytes(address: number, length: number): void
  _sbrk(increment: number): number
  _host_go_on(): number
  _host_waits(): number
  _host_move(fd: number, delta: number): number
  _host_arm(tag: number): void
  _malloc(size: number): number
  _free(ptr: number): void
  callMain(args?: string[]): number
}

export interface AttachOptions {
  sources?: Map<string, SourceVersion>
  onLine?: (path: string, line: number) => boolean
  recording?: boolean
  trustLua?: (chunk: LuaChunk) => boolean
  auxiliary?: (path: string) => boolean
  onPage?: (page: PageEvent) => void
  onParagraph?: (paragraph: ParagraphEvent) => void
  onRecord?: (record: RecordEvent) => void
}

/**
 * Functions supplied by the engine package (protocol + sources adapters).
 * Passed in as a parameter so this MIT package keeps no copy of engine code.
 */
export interface EngineBindings {
  attach(m: LiveModule, options?: AttachOptions): LiveEngineApi
  marks(m: LiveModule): Uint8Array
  source(bytes: Uint8Array): SourceVersion
  move(old: SourceVersion, next: SourceVersion, line: number): number
}

export interface SourceLocation {
  readonly path: string
  readonly line: number
}

export interface DifferingName {
  readonly key: StateKey
  readonly flags: number
  readonly before: bigint | undefined
  readonly after: bigint | undefined
  /** First subsequent assignment on the kept timeline. */
  readonly until: number
}

export interface StaleEntry {
  readonly key: StateKey
  readonly flags: number
  readonly restartId: CheckpointId
  readonly restartOrder: number
  readonly joinId: number
  readonly held: bigint | undefined
}

export interface JoinInput {
  /** Tip of the newly computed prefix where execution stopped early. */
  readonly fromId: CheckpointId
  /** Existing checkpoint on the kept branch where execution converged. */
  readonly ontoId: CheckpointId
  /** Safe checkpoint to restart from if a later edit reads a differing name. */
  readonly restartId: CheckpointId
  /** Chronological/page order used to choose the earliest safe restart across joins. */
  readonly restartOrder: number
  /** Names whose values differed at the stop point (including flag 8 if any). */
  readonly differing: readonly DifferingName[]
  /**
   * All kept checkpoints downstream of `ontoId` (including `ontoId` if kept).
   * If omitted, the store propagates along all descendants of `ontoId`.
   */
  readonly changedOutputs?: readonly string[]
  readonly keptIds?: Iterable<CheckpointId>
}

export interface StaleReadInput {
  readonly reads?: readonly string[]
  readonly rows?: readonly Pick<RecordRow, "key" | "flags">[]
  readonly missing?: readonly string[]
}

export type StaleCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly hits: readonly StaleEntry[]
      readonly file?: string
      readonly safeRestartId: CheckpointId
    }

export interface SaveOptions {
  readonly kind: CheckpointKind
  readonly pageNumber: number
  readonly costMs?: number
  readonly sourcePos?: SourceLocation
  readonly assigned?: ReadonlySet<StateKey>
  readonly consumed?: ReadonlyMap<string, number>
  readonly metadataBytes?: number
  readonly pin?: boolean
}

export interface SaveResult {
  readonly saved: boolean
  readonly id?: CheckpointId
  readonly reason?: "budget" | "corrupted"
  readonly bytes?: number
}

export interface RestoreOptions {
  /** Updated source versions (replaces the live `sources` map and MEMFS bytes atomically). */
  readonly sources?: ReadonlyMap<string, SourceVersion>
  /** Force a full restore from base/keyframe instead of incremental diff-restore. */
  readonly full?: boolean
  /** Files of `sources` that the run itself has changed before the checkpoint. */
  readonly keeps?: (path: string) => boolean
}

export interface StoreOptions {
  /** RAM ceiling including indexes and reusable buffers. Default: 144 MiB. */
  readonly budgetBytes?: number
  /** Optional empty, exclusive scratch file, owned and closed by the caller.
   * Disk and RAM have independent limits. */
  readonly file?: {
    truncate?(length: number): void
    read(buffer: Uint8Array, options: { at: number }): number
    write(buffer: Uint8Array, options: { at: number }): number
  }
  /** Limit the scratch file extent (default 2,304 MiB). Later slots use compressed memory within budgetBytes. */
  readonly maxFileBytes?: number
  /** Memory for the newest packets before they go into the file, besides budgetBytes (default 0). */
  readonly recentBytes?: number
  /** Bounds of the write flag reservation, in blocks. */
  readonly flagStartBlock?: number
  readonly flagEndBlock?: number
  /** Which folders there are with some files. Default: those that they are in. */
  readonly foldersOf?: (
    sources: ReadonlyMap<string, SourceVersion>
  ) => Iterable<string>
}

export interface StoreStats {
  readonly totalBytes: number
  readonly budgetBytes: number
  readonly diskBytes: number
  readonly liveDiskBytes: number
  readonly imageBytes: number
  /** Images that are in memory for a while, apart from totalBytes. */
  readonly recentBytes: number
  readonly indexBytes: number
  readonly fileSnapshotBytes: number
  readonly hostStateBytes: number
  readonly staleMetadataBytes: number
  readonly scratchBytes: number
  readonly checkpointCount: number
  readonly compressedPackets: number
  readonly rawPackets: number
  readonly deadReclaimedBytes: number
  readonly thinnedCount: number
  readonly evictedCount: number
  readonly currentId: CheckpointId | null
  readonly rootId: CheckpointId | null
  readonly corrupted: boolean
}

export interface CheckpointInfo {
  readonly id: CheckpointId
  readonly parentId: CheckpointId | null
  readonly depth: number
  readonly kind: CheckpointKind
  readonly pageNumber: number
  readonly costMs: number
  readonly sourcePos?: SourceLocation
  readonly payloadBytes: number
  readonly pinned: number
}
