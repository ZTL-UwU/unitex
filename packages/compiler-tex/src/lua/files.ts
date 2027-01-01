import { languageModule } from "./modules.ts"
import { nextModule } from "./cjk.ts"
import { instrument, kernel } from "./kernel.ts"
import type { LuaChunk, LuaPolicy } from "./policy.ts"

type Read = (path: string) => Uint8Array | null

/** Expose observed files only for the parser loads that need them.
 * The kernel can still be pending at a checkpoint. The module pairs
 * load synchronously, so a pending module never survives a step. */
export class LuaFiles {
  readonly #files: Map<string, Uint8Array>
  readonly #read: Read
  readonly #kernel: Uint8Array | null
  readonly #policy: Pick<LuaPolicy, "trust">
  #pending?: string
  #kernelNext = true

  constructor(
    files: Map<string, Uint8Array>,
    read: Read,
    policy: Pick<LuaPolicy, "trust">
  ) {
    this.#files = files
    this.#read = read
    this.#policy = policy
    const original = read(kernel)
    this.#kernel = original && instrument(original)
    this.restore(true)
  }

  get kernelNext() {
    return this.#kernelNext
  }

  restore(kernelNext: boolean) {
    this.clearModule()
    if (kernelNext && this.#kernel) this.#files.set(kernel, this.#kernel)
    else this.#files.delete(kernel)
    this.#kernelNext = kernelNext
  }

  clearModule() {
    if (this.#pending) this.#files.delete(this.#pending)
    this.#pending = undefined
  }

  trust = (chunk: LuaChunk) => {
    if (chunk.name === "@" + kernel) this.restore(false)
    else this.clearModule()
    if (!this.#policy.trust(chunk)) return false
    const next =
      chunk.kind === "direct"
        ? languageModule(chunk.bytes, this.#read)
        : chunk.kind === "file"
          ? nextModule(chunk.name, this.#read)
          : undefined
    if (next) {
      this.#files.set(next.file, next.bytes)
      this.#pending = next.file
    }
    return true
  }
}
