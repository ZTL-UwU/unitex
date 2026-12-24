// Neither DOM nor Node types here. Both provide these.
export type Timer = { readonly timer: unique symbol }
declare function setTimeout(action: () => void, ms: number): Timer
declare function clearTimeout(timer: Timer | null): void

// Looked up on every call, because tests replace the global functions.
export const startTimer = (action: () => void, ms: number) =>
  setTimeout(action, ms)
export const stopTimer = (timer: Timer | null) => clearTimeout(timer)

/** The promise's value, or `late` if it takes longer than `ms`. */
export function limitTime<T>(
  promise: Promise<T>,
  ms: number,
  late: T
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = startTimer(() => resolve(late), ms)
    promise.then(resolve, reject).finally(() => stopTimer(timer))
  })
}
