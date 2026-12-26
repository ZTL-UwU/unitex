import type { FileNode, Node, Opener } from "./store.ts"

/**
 * The parts of Emscripten's module that we use. `host.mjs` belongs to
 * `host.wasm`, so both change only together, with the engine's version.
 */
export interface FsNode {
  id: number
  name: string
  parent: FsNode
  mode: number
  mount?: { opts?: { store?: unknown } } | undefined
  node_ops: unknown
  stream_ops: unknown
  /** Ours: what it stands for in the store. */
  stored: Node
  path: string
  known?: Map<string, FsNode>
}
export interface FsStream {
  fd: number
  path?: string
  node: FsNode
  flags: number
  position: number
  /** Ours: how a run reads it. See `Book`. */
  use?: unknown
}
export interface FileSystem {
  streams: (FsStream | null | undefined)[]
  /** Ours: tells the store which files are open. */
  opener?: Opener
  ErrnoError: new (errno: number) => Error & { errno: number }
  createNode(
    parent: FsNode | null,
    name: string,
    mode: number,
    device: number
  ): FsNode
  hashAddNode(node: FsNode): void
  mount(type: unknown, options: unknown, path: string): unknown
  mkdir(path: string): unknown
  chdir(path: string): void
  makedev(major: number, minor: number): number
  registerDevice(device: number, operations: object): void
  mkdev(path: string, device: number): unknown
  open(path: string, flags: string | number, ...rest: unknown[]): FsStream
  lookupPath(path: string): { node: FsNode }
  createStream(stream: object, fd: number): FsStream
  closeStream(fd: number): void
}
export interface HostModule {
  FS: FileSystem
  ENV: Record<string, string>
  HEAPU8: Uint8Array
  wasmMemory: WebAssembly.Memory
  callMain(args: string[]): number
  stackSave(): number
  stackRestore(stack: number): void
  _sbrk(bytes: number): number
  _host_go_on(): number
  _host_waits(): number
  /** Starts the C library again, after its memory was put back. */
  startAgain(): void
  /** Called often. 1 makes the engine pause, and an exception ends it. */
  tick(): number
}
export type CreateHost = (options: object) => HostModule

export const isFile = (node: Node): node is FileNode => !node.kids
