import { isLastEvent, type CompileEvent } from "@unitex/compiler-api"

/** Holds the events of one compile until someone reads them. */
export class EventQueue implements AsyncIterable<CompileEvent> {
  readonly #events: CompileEvent[] = []
  #wake: (() => void) | null = null

  push(event: CompileEvent) {
    this.#events.push(event)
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
