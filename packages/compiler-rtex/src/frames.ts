import { frameBytes, waitingFrameBytes } from "./limits.ts"

/** An empty frame is not free either. */
const overhead = 128

/** What an engine sends the core: pieces with their length before each. */
export class Frames {
  readonly #ready: Uint8Array[] = []
  #waiting = 0
  readonly #head = new Uint8Array(4)
  #headLength = 0
  #frame: Uint8Array | null = null
  #at = 0

  get length() {
    return this.#ready.length
  }

  shift(): Uint8Array | undefined {
    const frame = this.#ready.shift()
    if (frame) this.#waiting -= frame.length + overhead
    return frame
  }

  /** Takes the next bytes. False if they are more than an engine can send. */
  write(data: Uint8Array): boolean {
    for (let at = 0; at < data.length;) {
      if (!this.#frame) {
        this.#head[this.#headLength++] = data[at++]!
        if (this.#headLength < 4) continue
        this.#headLength = 0
        const length = new DataView(this.#head.buffer).getUint32(0, true)
        this.#waiting += length + overhead
        if (length > frameBytes || this.#waiting > waitingFrameBytes) {
          return false
        }
        this.#frame = new Uint8Array(length)
        this.#at = 0
      }
      const part = data.subarray(at, at + this.#frame.length - this.#at)
      this.#frame.set(part, this.#at)
      this.#at += part.length
      at += part.length
      if (this.#at < this.#frame.length) continue
      this.#ready.push(this.#frame)
      this.#frame = null
    }
    return true
  }
}
