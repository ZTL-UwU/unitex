/** Lets those who want the same thing have it one after another. */
export class Turns {
  readonly #last = new Map<string, Promise<unknown>>()

  isFree(key: string) {
    return !this.#last.has(key)
  }

  /**
   * Resolves when it is the caller's turn, with a function that ends the turn.
   * Rejects if `signal` aborts first.
   */
  async take(key: string, signal: AbortSignal): Promise<() => void> {
    const before = this.#last.get(key)
    let end!: () => void
    const mine = new Promise<void>((resolve) => (end = resolve))
    const both = Promise.all([before, mine]).then(() => {
      if (this.#last.get(key) === both) this.#last.delete(key)
    })
    this.#last.set(key, both)
    try {
      await untilAborted(before, signal)
      return end
    } catch (error) {
      end()
      throw error
    }
  }
}

function untilAborted(
  promise: Promise<unknown> | undefined,
  signal: AbortSignal
) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort)
    void Promise.resolve(promise).then(() => {
      signal.removeEventListener("abort", abort)
      resolve()
    })
  })
}
