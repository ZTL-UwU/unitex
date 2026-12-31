import type {
  CompileEvent,
  CompileRequest,
  PageRange,
} from "@unitex/compiler-api"
import { awake } from "./heartbeat.ts"
import { batch, type Pages } from "./pages.ts"

const firstPages: PageRange = { first: 0, last: 2 }
const patience = 250

/** Sends only what changed since the preceding preview, including across a
 * cancellation. A stop can show every page, but only settlement is complete. */
export class Publication {
  readonly #pages: Pages
  readonly #turn: () => Promise<void>
  readonly #emit: (event: CompileEvent) => void
  readonly #request: CompileRequest
  readonly view: PageRange
  #sentAt = awake()
  #sent = false

  constructor(
    pages: Pages,
    request: CompileRequest,
    emit: (event: CompileEvent) => void,
    turn: () => Promise<void>
  ) {
    this.#pages = pages
    this.#request = request
    this.#emit = emit
    this.#turn = turn
    this.view = request.viewport ?? firstPages
    if (request.fullPreview) pages.startAgain()
  }

  send(output: ReturnType<Pages["nothingNew"]>) {
    this.#sent = true
    this.#sentAt = awake()
    this.#emit({ type: "preview", revision: this.#request.revision, output })
  }

  /** A changed page in view can leave immediately. For a change before
   * the view, wait until the visible range has been reached. */
  async reached(focus: number, opening: boolean) {
    const { view } = this
    const pages = this.#pages
    const isEmpty = opening || this.#request.fullPreview
    const isPast = pages.reached > view.last
    if (
      !this.#sent &&
      !isEmpty &&
      !isPast &&
      (pages.reached <= view.first || pages.reached !== focus)
    )
      return
    const isInView = pages.reached <= view.last + 1
    if (
      this.#sent &&
      !isInView &&
      pages.waiting < batch &&
      awake() - this.#sentAt <= patience
    )
      return
    const output = await pages.next(view, false)
    if (output) this.send(output)
    else if (!this.#sent && isPast && !isEmpty)
      this.send(pages.nothingNew(false))
  }

  async flush(settled: boolean) {
    for (;;) {
      const output = await this.#pages.next(this.view, settled)
      if (!output) break
      this.send(output)
      await this.#turn()
    }
    if (!this.#sent) this.send(this.#pages.nothingNew(settled))
  }
}
