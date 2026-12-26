import { StorageFull, type Reader } from "./store.ts"

/** A file outside of the worker's memory, or something that acts like one. */
export interface ScratchFile {
  read(at: number, to: Uint8Array): void
  /** Throws `StorageFull` if there is no room, unless it `must`. */
  write(at: number, from: Uint8Array, must?: boolean): void
  isMemory?: boolean
}

const block = 4096
const rounded = (size: number) => Math.ceil(size / block) * block

/** Room in one file for many pieces that come and go. */
export class Scratch {
  readonly #file: ScratchFile
  readonly #limit: number
  /** Gaps as [start, size], by their start. */
  readonly #free: [number, number][] = []
  #end = 0

  constructor(file: ScratchFile, limit: number) {
    this.#file = file
    this.#limit = limit
  }

  /** Puts bytes there, and gives a function that gets them back. */
  readonly spill = (data: Uint8Array): Reader => {
    const size = data.length
    const at = this.#take(rounded(size))
    this.#file.write(at, data, true)
    let isThere = true
    const read: Reader = (from, to) => {
      if (!isThere) throw new Error("These bytes are gone")
      const part = new Uint8Array(Math.min(to, size) - from)
      this.#file.read(at + from, part)
      return part
    }
    read.free = () => {
      if (isThere) this.#give(at, rounded(size))
      isThere = false
    }
    return read
  }

  #take(size: number): number {
    for (const [i, [at, room]] of this.#free.entries()) {
      if (room < size) continue
      if (room === size) this.#free.splice(i, 1)
      else this.#free[i] = [at + size, room - size]
      return at
    }
    if (this.#end + size > this.#limit) throw new StorageFull("No space left")
    const at = this.#end
    this.#end += size
    return at
  }

  #give(at: number, size: number) {
    const free = this.#free
    let low = 0
    for (let high = free.length; low < high;) {
      const middle = (low + high) >> 1
      if (free[middle]![0] < at) low = middle + 1
      else high = middle
    }
    if (low < free.length && at + size === free[low]![0]) {
      size += free[low]![1]
      free.splice(low, 1)
    }
    const before = free[low - 1]
    if (before && before[0] + before[1] === at) before[1] += size
    else free.splice(low, 0, [at, size])
  }
}

/**
 * A file that goes on in memory when the browser gives it no more room, which can
 * happen at any time. Everything in it begins at a multiple of 4 KB.
 */
export function withOverflow(file: ScratchFile): ScratchFile {
  const memory = memoryFile()
  /** The blocks that are in memory. */
  const over = new Set<number>()
  const each = (
    length: number,
    at: number,
    move: (from: number, to: number, isOver: boolean) => void
  ) => {
    const isOver = (i: number) => over.has((at + i) / block)
    for (let i = 0; i < length;) {
      const start = i
      while (i < length && isOver(i) === isOver(start)) i += block
      move(start, Math.min(i, length), isOver(start))
    }
  }
  const mark = (at: number, length: number, isOver: boolean) => {
    if (!isOver && over.size === 0) return
    for (let i = 0; i < length; i += block) {
      if (isOver) over.add((at + i) / block)
      else over.delete((at + i) / block)
    }
  }
  return {
    read(at, to) {
      if (over.size === 0) return file.read(at, to)
      // Parts of a piece may be asked for, from any place in it.
      const inside = at % block
      const first = Math.min(block - inside, to.length)
      if (inside > 0) {
        const from = over.has((at - inside) / block) ? memory : file
        from.read(at, to.subarray(0, first))
        at += first
        to = to.subarray(first)
      }
      each(to.length, at, (from, end, isOver) =>
        (isOver ? memory : file).read(at + from, to.subarray(from, end))
      )
    },
    write(at, from, must = false) {
      try {
        file.write(at, from)
        mark(at, from.length, false)
      } catch (error) {
        if (!must || !(error instanceof StorageFull)) throw error
        memory.write(at, from)
        mark(at, from.length, true)
      }
    },
  }
}

/** For browsers without files of their own, as in some private windows. */
export function memoryFile(): ScratchFile {
  const size = 2 ** 20
  const parts: Uint8Array[] = []
  const each = (
    at: number,
    length: number,
    move: (part: Uint8Array, from: number) => void
  ) => {
    for (let done = 0; done < length;) {
      const inside = (at + done) % size
      const count = Math.min(size - inside, length - done)
      const part = (parts[Math.floor((at + done) / size)] ??= new Uint8Array(
        size
      ))
      move(part.subarray(inside, inside + count), done)
      done += count
    }
  }
  return {
    isMemory: true,
    read: (at, to) => each(at, to.length, (part, from) => to.set(part, from)),
    write: (at, from) =>
      each(at, from.length, (part, start) =>
        part.set(from.subarray(start, start + part.length))
      ),
  }
}
