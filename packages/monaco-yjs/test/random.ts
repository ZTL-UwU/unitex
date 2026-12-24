/** Random numbers that are the same for the same seed (mulberry32). */
export class Random {
  private state: number

  constructor(seed: number) {
    this.state = seed
  }

  /** From 0 up to, but not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }

  /** A whole number from 0 up to, but not including, `limit`. */
  below(limit: number): number {
    return Math.floor(this.next() * limit)
  }

  chance(probability: number): boolean {
    return this.next() < probability
  }

  pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)]!
  }
}

/**
 * Runs `sequence` for many seeds. A failure names its seed, and SEED repeats
 * it. SEQUENCES says how many to run, starting at SEED or at 1.
 */
export async function forSeeds(
  count: number,
  env: { SEED?: string; SEQUENCES?: string },
  sequence: (random: Random, seed: number) => void | Promise<void>
): Promise<void> {
  const first = Number(env.SEED || 1)
  const total = Number(env.SEQUENCES || (env.SEED ? 1 : count))
  for (let seed = first; seed < first + total; seed++) {
    try {
      await sequence(new Random(seed), seed)
    } catch (error) {
      throw new Error(`Failed with SEED=${seed}`, { cause: error })
    }
  }
}
