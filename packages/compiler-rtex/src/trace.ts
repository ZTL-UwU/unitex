import type { FsNode } from "./host-module.ts"
import { rememberedPaths, writtenFiles } from "./limits.ts"
import type { Content, Node } from "./store.ts"

/** A part of a file as an engine has read it. */
export interface Use {
  content: Content
  size: number
  /** Read by rtex's search for definitions, which sees less. */
  isScan: boolean
  /** How far. */
  position: number
}

/** What an engine has done with the files of the project. */
export class Trace {
  readonly reads = new Map<string, Use[]>()
  /** Paths that were not there. */
  readonly missing = new Set<string>()
  readonly written = new Map<string, FsNode>()
  /** How much there is of the first two. */
  #count = 0

  /**
   * It has read more than anyone can remember. Then nobody can tell whether it
   * would read the same again, so it cannot be copied any more.
   */
  get isFull() {
    return this.#count >= rememberedPaths
  }

  #add(): boolean {
    if (this.isFull) return false
    this.#count++
    if (!this.isFull) return true
    this.reads.clear()
    this.missing.clear()
    return false
  }

  addMissing(path: string) {
    if (!this.missing.has(path) && this.#add()) this.missing.add(path)
  }

  addRead(path: string, use: Use) {
    if (!this.#add()) return
    const uses = this.reads.get(path)
    if (uses) uses.push(use)
    else this.reads.set(path, [use])
  }

  addWritten(path: string, node: FsNode) {
    this.written.set(path, node)
    if (this.written.size > 2 * writtenFiles) this.forgetDeleted()
  }

  /** Files that it wrote and deleted. A copy must not bring them back. */
  forgetDeleted() {
    for (const [path, { stored }] of this.written) {
      if (isDeleted(stored)) this.written.delete(path)
    }
  }

  /** For a copy, which is this from then on. */
  static of(copy: Pick<Trace, "missing" | "reads">): Trace {
    const trace = new Trace()
    for (const [path, uses] of copy.reads) {
      trace.reads.set(path, uses)
      trace.#count += uses.length
    }
    for (const path of copy.missing) trace.missing.add(path)
    trace.#count += trace.missing.size
    return trace
  }
}

export const isDeleted = (node: Node) => !node.kids && node.links === 0
