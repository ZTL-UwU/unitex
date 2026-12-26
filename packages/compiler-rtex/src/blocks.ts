import type { ScratchFile } from "./scratch.ts"
import { StorageFull } from "./store.ts"

const size = 4096

function grown(list: Int32Array<ArrayBuffer>, length: number) {
  const next = new Int32Array(Math.max(length, list.length * 2))
  next.set(list)
  return next
}

/**
 * Finds the slot of a hash: a table with linear probing over `keys`, which has two
 * numbers per slot. A `Map` with 64-bit numbers would be millions of small
 * objects, which WebKit keeps for long.
 */
class Table {
  #slots = new Int32Array(1 << 17).fill(-1)
  #keys = new Int32Array(1 << 16)
  #count = 0

  #at(low: number, high: number): number {
    const slots = this.#slots
    const keys = this.#keys
    const mask = slots.length - 1
    for (let i = low & mask; ; i = (i + 1) & mask) {
      const slot = slots[i]!
      if (slot < 0) return i
      if (keys[2 * slot] === low && keys[2 * slot + 1] === high) return i
    }
  }

  get(low: number, high: number): number {
    return this.#slots[this.#at(low, high)]!
  }

  add(low: number, high: number, slot: number) {
    if (2 * slot + 1 >= this.#keys.length) {
      this.#keys = grown(this.#keys, 2 * slot + 2)
    }
    if (2 * ++this.#count > this.#slots.length) {
      const old = this.#slots
      this.#slots = new Int32Array(old.length * 2).fill(-1)
      for (const other of old) {
        if (other < 0) continue
        const [a, b] = [this.#keys[2 * other]!, this.#keys[2 * other + 1]!]
        this.#slots[this.#at(a, b)] = other
      }
    }
    this.#keys[2 * slot] = low
    this.#keys[2 * slot + 1] = high
    this.#slots[this.#at(low, high)] = slot
  }

  delete(slot: number) {
    const slots = this.#slots
    const keys = this.#keys
    const mask = slots.length - 1
    let gap = this.#at(keys[2 * slot]!, keys[2 * slot + 1]!)
    this.#count--
    // Moves back whatever would not be found any more after the gap.
    for (let i = (gap + 1) & mask; slots[i]! >= 0; i = (i + 1) & mask) {
      const home = keys[2 * slots[i]!]! & mask
      if (((i - home) & mask) >= ((i - gap) & mask)) {
        slots[gap] = slots[i]!
        gap = i
      }
    }
    slots[gap] = -1
  }
}

/** A copy of an engine's memory. */
export interface Snapshot {
  readonly hashes: Int32Array
  readonly slots: Int32Array
  readonly bytes: number
}

/**
 * Copies of an engine's memory outside of the worker's own. Every different block
 * of 4 KB is there once, however many copies have it.
 */
export class Blocks {
  readonly #file: ScratchFile
  readonly #module: WebAssembly.Module
  #limit: number
  readonly #table = new Table()
  #counts = new Int32Array(1 << 15)
  readonly #free: number[] = []
  #end = 0
  #memory!: WebAssembly.Memory
  #hash!: (at: number) => number
  #high!: () => number

  constructor(file: ScratchFile, module: WebAssembly.Module, limit: number) {
    this.#file = file
    this.#module = module
    this.#limit = limit
  }

  /** From now on, copies are of this memory. */
  use(memory: WebAssembly.Memory) {
    const { exports } = new WebAssembly.Instance(this.#module, {
      env: { memory },
    })
    this.#memory = memory
    this.#hash = exports.hash as (at: number) => number
    this.#high = exports.high as () => number
  }

  #hashes(count: number): Int32Array {
    const hashes = new Int32Array(2 * count)
    for (let i = 0; i < count; i++) {
      hashes[2 * i] = this.#hash(i * size)
      hashes[2 * i + 1] = this.#high()
    }
    return hashes
  }

  /** Moves neighbours together that are neighbours in the file too. */
  #runs(
    blocks: number[],
    slots: Int32Array,
    move: (at: number, part: Uint8Array) => void
  ) {
    const heap = new Uint8Array(this.#memory.buffer)
    for (let i = 0; i < blocks.length;) {
      const [block, slot] = [blocks[i]!, slots[blocks[i]!]!]
      let count = 1
      while (
        count < 1024 &&
        blocks[i + count] === block + count &&
        slots[block + count] === slot + count
      ) {
        count++
      }
      move(slot * size, heap.subarray(block * size, (block + count) * size))
      i += count
    }
  }

  /** Copies the first `bytes`. Null if there is no space, unless it `must`. */
  save(bytes: number, must = false): Snapshot | null {
    const count = Math.ceil(bytes / size)
    const hashes = this.#hashes(count)
    let missing = 0
    for (let i = 0; i < count; i++) {
      if (this.#table.get(hashes[2 * i]!, hashes[2 * i + 1]!) < 0) missing++
    }
    const end = this.#end + Math.max(0, missing - this.#free.length)
    if (!must && end * size > this.#limit) return null

    const before = this.#end
    const slots = new Int32Array(count)
    const added: number[] = []
    this.#free.sort((a, b) => b - a)
    for (let i = 0; i < count; i++) {
      const [low, high] = [hashes[2 * i]!, hashes[2 * i + 1]!]
      let slot = this.#table.get(low, high)
      if (slot < 0) {
        slot = this.#free.pop() ?? this.#end++
        if (slot >= this.#counts.length) {
          this.#counts = grown(this.#counts, slot + 1)
        }
        this.#table.add(low, high, slot)
        this.#counts[slot] = 0
        added.push(i)
      }
      slots[i] = slot
      this.#counts[slot]!++
    }
    const copy = { hashes, slots, bytes }
    try {
      this.#runs(added, slots, (at, part) => this.#file.write(at, part, must))
    } catch (error) {
      if (!(error instanceof StorageFull)) throw error
      // The browser has less room than it said. What is there stays usable.
      this.drop(copy)
      this.#limit = before * size
      return null
    }
    return copy
  }

  /** Puts a copy back. `end` is where the memory in use ends at the moment. */
  load({ hashes, slots }: Snapshot, end: number) {
    const now = this.#hashes(slots.length)
    const other: number[] = []
    for (let i = 0; i < slots.length; i++) {
      const isSame =
        now[2 * i] === hashes[2 * i] && now[2 * i + 1] === hashes[2 * i + 1]
      if (!isSame) other.push(i)
    }
    this.#runs(other, slots, (at, part) => this.#file.read(at, part))
    const top = slots.length * size
    if (end > top) new Uint8Array(this.#memory.buffer).fill(0, top, end)
  }

  drop({ slots }: Snapshot) {
    for (const slot of slots) {
      if (--this.#counts[slot]! > 0) continue
      this.#table.delete(slot)
      this.#free.push(slot)
    }
  }
}
