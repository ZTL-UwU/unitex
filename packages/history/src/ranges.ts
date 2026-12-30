const BLOCK = 4096

interface Range {
  start: number
  end: number
  value: number
}

/**
 * Says for each clock of one client which part it belongs to. Whoever comes
 * first keeps it. Updates repeat what others already said: a client that
 * reconnects sends all deletions it knows.
 *
 * The ranges are kept in blocks, so that adding one moves only a few others.
 */
export class ClockRanges {
  private readonly blocks = new Map<number, Range[]>()

  add(start: number, end: number, value: number): void {
    while (start < end) {
      const index = Math.floor(start / BLOCK)
      const stop = Math.min(end, (index + 1) * BLOCK)
      let block = this.blocks.get(index)
      if (!block) this.blocks.set(index, (block = []))
      addToBlock(block, start, stop, value)
      start = stop
    }
  }

  /** Divides a stretch where the value changes. Undefined where there is none. */
  *slices(
    start: number,
    end: number
  ): Generator<[start: number, end: number, value: number | undefined]> {
    let from = start
    let current: number | undefined
    for (const [at, value] of this.steps(start, end)) {
      if (value === current && at > start) continue
      if (at > from) yield [from, at, current]
      from = at
      current = value
    }
    if (end > from) yield [from, end, current]
  }

  private *steps(
    start: number,
    end: number
  ): Generator<[at: number, value: number | undefined]> {
    let at = start
    while (at < end) {
      const index = Math.floor(at / BLOCK)
      const stop = Math.min(end, (index + 1) * BLOCK)
      const block = this.blocks.get(index) ?? []
      for (let i = firstEndingAfter(block, at); at < stop; i++) {
        const range = block[i]
        if (!range || range.start >= stop) break
        if (range.start > at) yield [at, undefined]
        yield [Math.max(range.start, at), range.value]
        at = Math.min(range.end, stop)
      }
      if (at < stop) yield [at, undefined]
      at = stop
    }
  }

  /** Forgets these values. */
  dropFrom(value: number): void {
    for (const [index, block] of this.blocks) {
      if (!block.some((range) => range.value >= value)) continue
      this.blocks.set(
        index,
        block.filter((range) => range.value < value)
      )
    }
  }
}

function firstEndingAfter(block: readonly Range[], clock: number): number {
  let low = 0
  let high = block.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (block[middle]!.end > clock) high = middle
    else low = middle + 1
  }
  return low
}

function addToBlock(
  block: Range[],
  start: number,
  end: number,
  value: number
): void {
  let i = firstEndingAfter(block, start)
  while (start < end) {
    const next = block[i]
    if (next && next.start <= start) {
      start = next.end
      i++
      continue
    }
    const stop = next ? Math.min(end, next.start) : end
    const before = block[i - 1]
    if (before?.end === start && before.value === value) before.end = stop
    else block.splice(i++, 0, { start, end: stop, value })
    start = stop
  }
}
