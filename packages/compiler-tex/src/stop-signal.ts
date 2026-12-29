/**
 * Tells a worker to stop while it is in the middle of a call and cannot read its
 * messages. The page makes an address that leads to nothing but one byte, and
 * takes it back. A worker may ask for it without a promise.
 */
export class StopSignal {
  #url: string | null = null

  /** A new address for the worker. */
  arm(): string {
    this.clear()
    return (this.#url = URL.createObjectURL(new Blob(["1"])))
  }

  /** Also right when nothing runs: an old address is of no use to anyone. */
  clear() {
    if (this.#url) URL.revokeObjectURL(this.#url)
    this.#url = null
  }
}

/** In the worker: whether the page took the address back. */
export function isStopped(url: string): boolean {
  const request = new XMLHttpRequest()
  try {
    request.open("GET", url, false)
    request.send()
    return request.status !== 200
  } catch {
    return true
  }
}
