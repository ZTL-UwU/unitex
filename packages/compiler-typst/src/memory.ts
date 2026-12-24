/** By then the caches hold as much as they will. See `maxCacheAge`. */
const settledAfter = 20
const maxGrowth = 256 * 2 ** 20

/**
 * Says when a worker should be replaced. Typst keeps about 0.1 MiB from every
 * edit of a long document, and WebAssembly never gives memory back.
 */
export class MemoryWatch {
  #builds = 0
  #settled = 0

  /** Takes the memory after a build. */
  hasGrown(bytes: number): boolean {
    if (++this.#builds <= settledAfter) this.#settled = bytes
    return bytes > this.#settled + maxGrowth
  }
}
