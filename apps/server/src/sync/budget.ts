/** Fast typing is about 60 messages a second. */
const COSTS_PER_SECOND = 200
const SAVED_COSTS = 1000

/** One more for each 64 KiB that is sent or answered. */
export const costOfBytes = (bytes: number) => bytes / (64 * 1024)
/** For what takes long, so that nobody gets more than a tenth of the time. */
export const costOfTime = (ms: number) => 2 * ms
/** Not more, because someone else may have made the project slow. */
export const costOfOpening = (ms: number) => Math.min(500, costOfTime(ms))

/**
 * What one account may have the server do, in all its connections together.
 * Each message costs 1, and more if it is large or slow.
 */
export class Budget {
  private left = SAVED_COSTS
  private at = Date.now()

  spend(cost: number): void {
    const now = Date.now()
    const earned = ((now - this.at) / 1000) * COSTS_PER_SECOND
    this.left = Math.min(SAVED_COSTS, this.left + earned) - cost
    this.at = now
  }

  /** Waits until something is left, whoever spends meanwhile. */
  async available(): Promise<void> {
    while (this.waitMs > 0) {
      // Does not keep the server from stopping.
      const { waitMs } = this
      await new Promise((done) => setTimeout(done, waitMs).unref())
    }
  }

  /** How long until something is left to spend. */
  get waitMs(): number {
    this.spend(0)
    return Math.max(0, (-this.left / COSTS_PER_SECOND) * 1000)
  }
}
