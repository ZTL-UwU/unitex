import { isLastEvent, type CompileEvent } from "@unitex/compiler-api"

/** Holds the events of one compile until someone reads them. */
export class EventQueue implements AsyncIterable<CompileEvent> {
  readonly #events: CompileEvent[] = []
  #isOver = false
  #wake: (() => void) | null = null
  #over!: () => void
  /** Resolves when the last event is here, read or not. */
  readonly last = new Promise<void>((resolve) => (this.#over = resolve))

  /** Does nothing after the last event. */
  push(event: CompileEvent) {
    if (this.#isOver) return
    this.#events.push(event)
    this.#isOver = isLastEvent(event)
    if (this.#isOver) this.#over()
    this.#wake?.()
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const event = this.#events.shift()
      if (event) {
        yield event
        if (isLastEvent(event)) return
      } else {
        await new Promise<void>((resolve) => (this.#wake = resolve))
      }
    }
  }
}
