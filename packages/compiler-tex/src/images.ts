import { createCodec } from "./zeros.ts"
import type { StoreOptions } from "./types.ts"

// A checkpoint is a complete address map. Each region shares its unchanged
// index with its parent. Runs in a changed region refer directly to immutable
// packets from any generation. No decoding or copying old data on save.
const BLOCK = 256
const REGION = 1024 // blocks
const PACKET = 256 // blocks
const SIZE = PACKET * BLOCK

interface Packet {
  refs: number
  offset?: number
  stored?: number
  data?: Uint8Array
  length: number
  transfers?: number[]
}

interface Region {
  refs: number
  // Pairs of exclusive end within the region and first block address.
  // Address zero denotes an implicit run of zeros.
  runs: Uint32Array
}

export type Image = readonly (Region | undefined)[]

export class Images {
  private readonly file: StoreOptions["file"]
  private readonly fileLimit: number
  /**
   * Packets in memory although there is a file, the last used at the end. They
   * are not in it yet, or are needed again and again.
   */
  private readonly recent = new Set<Packet>()
  private readonly recentLimit: number
  recentBytes = 0
  private readonly holes = new Map<number, number[]>()
  private writable = true
  private readonly codec = createCodec()
  diskBytes = 0
  liveDiskBytes = 0
  private readonly skipStart: number
  private readonly skipEnd: number
  private readonly slots: (Packet | undefined)[] = [undefined]
  private readonly free: number[] = []
  private readonly plain = this.codec.raw
  private readonly compressed = this.codec.packed
  private readonly addresses = new Uint32Array(REGION)
  private readonly runs = new Uint32Array(REGION * 2)
  private readonly queued: number[] = []
  indexBytes = 0
  /** In memory, without the recent ones, which have a limit of their own. */
  dataBytes = 0
  compressedCount = 0
  rawCount = 0

  constructor(options: StoreOptions) {
    this.file = options.file
    this.fileLimit = options.maxFileBytes ?? 2304 * 1048576
    this.recentLimit = options.recentBytes ?? 0

    this.skipStart = options.flagStartBlock ?? 4
    this.skipEnd = options.flagEndBlock ?? 65552
  }

  get scratchBytes() {
    return (
      this.codec.scratchBytes +
      this.addresses.byteLength +
      this.runs.byteLength +
      this.slots.length * 40
    )
  }

  // Bin extents by rounded compressed size. Freed ranges are reused
  // without copying live packets or changing their addresses.
  private spill(packet: Packet, bytes: Uint8Array) {
    if (!this.file || !this.writable) return false
    const span = Math.ceil(bytes.length / 1024) * 1024
    let at = this.holes.get(span)?.pop()
    // At the cap, use the smallest larger hole and return the remainder
    // to its size class. No live packet has to move.
    if (at === undefined && this.diskBytes + span > this.fileLimit) {
      for (let size = span + 1024; size <= SIZE; size += 1024) {
        at = this.holes.get(size)?.pop()
        if (at !== undefined) {
          this.freeExtent(at + span, size - span)
          break
        }
      }
    }
    at ??= this.diskBytes
    if (at + span > this.fileLimit) return false
    this.diskBytes = Math.max(this.diskBytes, at + span)
    try {
      if (this.file.write(bytes, { at }) !== bytes.length)
        throw new Error("Short write")
    } catch {
      // A failed handle may still be readable. Never risk another write.
      this.writable = false
      return false
    }
    packet.offset = at
    this.liveDiskBytes += span
    return true
  }

  private write(id: number, length: number) {
    const packet = this.slots[id]!
    const raw = this.plain.subarray(0, length)
    const n = this.codec.encode(length)
    const bytes = n < 0 || n >= length ? raw : this.compressed.subarray(0, n)
    const isRecent = this.recentLimit > 0 && !!this.file
    // Without memory for the copy, this throws before the packet has a length.
    if (isRecent || !this.spill(packet, bytes)) packet.data = bytes.slice()
    packet.stored = bytes.length
    packet.length = length
    if (bytes.length === length) this.rawCount++
    else this.compressedCount++
    if (isRecent) this.keep(packet)
    else if (packet.data) this.dataBytes += bytes.length
  }

  /**
   * While someone types, a page is set again and again: the same packets come
   * back, and the new ones soon go. In private windows each use of the file
   * takes 0.1 ms, which adds up to more than the page itself. A quick file is
   * better than these copies, so there the limit is 0.
   */
  private keep(packet: Packet) {
    this.recent.add(packet)
    this.recentBytes += packet.stored!
    for (const old of this.recent) {
      if (this.recentBytes <= this.recentLimit) return
      this.forget(old)
      if (old.offset !== undefined || this.spill(old, old.data!))
        old.data = undefined
      // Without room in the file it stays in memory for good.
      else this.dataBytes += old.stored!
    }
  }

  private forget(packet: Packet) {
    if (!this.recent.delete(packet)) return false
    this.recentBytes -= packet.stored!
    return true
  }

  private freeExtent(offset: number, span: number) {
    const bin = this.holes.get(span) ?? []
    bin.push(offset)
    this.holes.set(span, bin)
  }

  private releaseSlot(id: number) {
    const packet = this.slots[id]!
    if (--packet.refs) return
    if (packet.length) {
      const isRecent = this.forget(packet)
      if (packet.offset !== undefined) {
        const span = Math.ceil(packet.stored! / 1024) * 1024
        this.freeExtent(packet.offset, span)
        this.liveDiskBytes -= span
      } else if (!isRecent) this.dataBytes -= packet.data!.length
      if (packet.stored === packet.length) this.rawCount--
      else this.compressedCount--
    }
    this.slots[id] = undefined
    this.free.push(id)
    this.indexBytes -= 160
  }

  trimFile() {
    if (
      !this.file?.truncate ||
      !this.writable ||
      this.diskBytes - this.liveDiskBytes < 8 * 1048576
    )
      return
    let end = 0
    for (const packet of this.slots)
      if (packet?.offset !== undefined)
        end = Math.max(
          end,
          packet.offset + Math.ceil(packet.stored! / 1024) * 1024
        )
    if (end === this.diskBytes) return
    try {
      this.file.truncate(end)
      this.diskBytes = end
      for (const [size, bin] of this.holes)
        this.holes.set(
          size,
          bin.filter((at) => at < end)
        )
    } catch {
      this.writable = false
    }
  }

  clearFile() {
    if (!this.file || !this.file.truncate || this.liveDiskBytes) return
    try {
      this.file.truncate(0)
      this.diskBytes = 0
      this.holes.clear()
    } catch {
      this.writable = false
    }
  }

  private expand(region?: Region) {
    this.addresses.fill(0)
    if (!region) return
    let block = 0
    for (let i = 0; i < region.runs.length; i += 2) {
      const end = region.runs[i]!
      let address = region.runs[i + 1]!
      if (!address) block = end
      else while (block < end) this.addresses[block++] = address++
    }
  }

  private pack(): Region {
    let count = 0
    for (let i = 0; i < REGION;) {
      const address = this.addresses[i]!
      const start = i++
      const limit = address
        ? Math.min(REGION, start + PACKET - (address % PACKET))
        : REGION
      while (
        i < limit &&
        this.addresses[i] === (address ? address + i - start : 0)
      )
        i++
      this.runs[count++] = i
      this.runs[count++] = address
    }
    const runs = this.runs.slice(0, count)
    for (let i = 1; i < count; i += 2) {
      if (runs[i]) this.slots[runs[i]! >>> 8]!.refs++
    }
    this.indexBytes += 160 + runs.byteLength
    return { refs: 1, runs }
  }

  release(image: Image) {
    this.indexBytes -= image.length * 8 + 64
    for (const region of image) {
      if (!region || --region.refs) continue
      this.indexBytes -= 160 + region.runs.byteLength
      for (let i = 1; i < region.runs.length; i += 2) {
        const address = region.runs[i]!
        if (address) this.releaseSlot(address >>> 8)
      }
    }
  }

  capture(
    heap: Uint8Array,
    flags: Uint8Array,
    parent: Image | undefined,
    room: () => boolean
  ): Image {
    const image = new Array<Region | undefined>(
      Math.ceil(flags.length / REGION)
    )
    this.indexBytes += image.length * 8 + 64
    let slot = 0,
      used = 0
    const pending: number[] = []
    const finish = () => {
      if (!slot) return
      this.write(slot, used * BLOCK)
      this.releaseSlot(slot)
      slot = 0
      used = 0
      if (!room()) throw new RangeError("Checkpoint budget")
    }
    try {
      for (let r = 0; r < image.length; r++) {
        const base = r * REGION
        const end = Math.min(base + REGION, flags.length)
        const prev = parent?.[r]
        if (parent && flags.subarray(base, end).indexOf(1) === -1) {
          if (prev) prev.refs++
          image[r] = prev
          continue
        }
        this.expand(prev)
        for (let b = base; b < end;) {
          if (b >= this.skipStart && b < this.skipEnd) {
            b = this.skipEnd
            continue
          }
          if (parent && !flags[b]) {
            // native indexOf skips clean spans without per-byte JS dispatch
            const next = flags.indexOf(1, b + 1)
            b = next < 0 ? end : Math.min(end, next)
            continue
          }
          if (!slot) {
            slot = this.free.pop() ?? this.slots.length
            this.slots[slot] = { refs: 1, length: 0 }
            this.indexBytes += 160
          }
          const first = b
          const stop = Math.min(
            end,
            b + PACKET - used,
            b < this.skipStart ? this.skipStart : end
          )
          while (b < stop && (!parent || flags[b])) {
            this.addresses[b - base] = slot * PACKET + used + b - first
            b++
          }
          this.plain.set(heap.subarray(first * BLOCK, b * BLOCK), used * BLOCK)
          used += b - first
          if (used === PACKET) {
            // The first reference belongs to the in-progress image until
            // the region containing the end of this packet has been packed.
            this.write(slot, SIZE)
            pending.push(slot)
            slot = 0
            used = 0
            if (!room()) throw new RangeError("Checkpoint budget")
          }
        }
        image[r] = this.pack()
        for (const id of pending) this.releaseSlot(id)
        pending.length = 0
      }
      finish()
      return image
    } catch (error) {
      if (slot) this.releaseSlot(slot)
      for (const id of pending) this.releaseSlot(id)
      this.release(image)
      throw error
    }
  }

  private read(id: number): Uint8Array {
    const packet = this.slots[id]!
    let data = packet.data
    if (!data) {
      data = this.compressed.subarray(0, packet.stored)
      try {
        if (this.file!.read(data, { at: packet.offset! }) !== data.length)
          throw new Error("Short checkpoint read")
      } catch (error) {
        this.writable = false
        throw error
      }
      if (this.recentLimit) {
        try {
          packet.data = data.slice()
          this.keep(packet)
        } catch {
          // No memory for a copy. The file still has it.
        }
      }
    } else if (this.recent.delete(packet)) this.recent.add(packet)
    if (data.length === packet.length) return data

    if (packet.data) this.compressed.set(data)
    if (this.codec.decode(packet.length) !== data.length)
      throw new Error("Invalid packet")

    return this.plain
  }

  // Group disjoint runs by packet so even a far jump reads each packet once.
  restore(heap: Uint8Array, flags: Uint8Array, target: Image, current?: Image) {
    try {
      for (let r = 0; r < Math.ceil(flags.length / REGION); r++) {
        const base = r * REGION
        const end = Math.min(flags.length - base, REGION)
        const region = target[r]
        if (
          current &&
          region === current[r] &&
          flags.subarray(base, base + end).indexOf(1) === -1
        )
          continue
        this.expand(current?.[r])
        const runs = region?.runs
        let i = 0
        for (let j = 0; i < end; j += 2) {
          const limit = Math.min(end, runs?.[j] ?? end)
          const address = runs?.[j + 1] ?? 0
          const first = i
          while (i < limit) {
            const pos = address ? address + i - first : 0
            if (current && this.addresses[i] === pos && !flags[base + i]) {
              i++
              continue
            }
            const start = i++
            while (
              i < limit &&
              (!current ||
                flags[base + i] ||
                this.addresses[i] !== (address ? address + i - first : 0))
            )
              i++
            const dest = (base + start) * BLOCK
            const len = (i - start) * BLOCK
            if (!pos) {
              // Never overwrite flags while the restore still needs them.
              if (base + start < this.skipStart)
                heap.fill(0, dest, Math.min(dest + len, this.skipStart * BLOCK))
              if (base + i > this.skipEnd)
                heap.fill(0, Math.max(dest, this.skipEnd * BLOCK), dest + len)
              continue
            }
            const id = pos >>> 8
            const packet = this.slots[id]!
            if (!packet.transfers) {
              this.queued.push(id)
              packet.transfers = []
            }
            packet.transfers.push(dest, (pos % PACKET) * BLOCK, len)
          }
        }
      }
      for (const id of this.queued) {
        const data = this.read(id)
        const transfers = this.slots[id]!.transfers!
        for (let j = 0; j < transfers.length; j += 3) {
          const from = transfers[j + 1]!
          heap.set(data.subarray(from, from + transfers[j + 2]!), transfers[j]!)
        }
      }
      flags.fill(0)
    } finally {
      for (const id of this.queued) this.slots[id]!.transfers = undefined
      this.queued.length = 0
    }
  }
}
