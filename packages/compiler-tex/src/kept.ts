import type { PageRange } from "@unitex/compiler-api"
import type { Engine } from "./engine.ts"
import type { IndexedPage, StopDecision } from "./live-stop.ts"
import type { Pages } from "./pages.ts"
import { editsBetween } from "./plan.ts"
import type { SourceVersion } from "./types.ts"

type Sources = ReadonlyMap<string, SourceVersion>

/**
 * A checkpoint from the previous run may still accelerate a distant edit.
 * Only use it for the visible page. Its PDF prefix, diagnostics and writes
 * belong to the old run. The ordinary timeline always finishes the work.
 */
export class KeptCheckpoints {
  readonly #sources: Sources
  readonly #offset: number
  readonly #suffix: readonly IndexedPage[]

  constructor(
    engine: Engine,
    from: IndexedPage,
    onto: IndexedPage,
    suffix: readonly IndexedPage[],
    decision: StopDecision
  ) {
    const { runner } = engine
    this.#sources = new Map(runner.sources)
    this.#offset = from.number - onto.number
    this.#suffix = suffix
    runner.keepBranch({
      fromId: from.checkpointId,
      ontoId: onto.checkpointId,
      restartId: from.checkpointId,
      restartOrder: from.number,
      differing: decision.differing,
      changedOutputs: decision.changedOutputs,
      keptIds: suffix.map((p) => p.checkpointId),
    })
  }

  async preview(
    engine: Engine,
    sources: Sources,
    view: PageRange,
    normal: number,
    pages: Pages,
    turn: () => Promise<void>
  ) {
    if (view.first < normal + 3) return null
    const edits = editsBetween(this.#sources, sources)
    if (!edits?.length) return null
    const { runner } = engine
    const start = this.#suffix.findLast(
      (p) =>
        p.number + this.#offset <= view.first &&
        p.number + this.#offset > normal &&
        runner.canStartFrom(p.checkpointId, sources)
    )
    if (!start) return null

    const putBack = engine.takeNewPdf()
    try {
      engine.restore(start.checkpointId, sources)
      engine.begin(2000, () => false)
      for (;;) {
        const out = engine.step(20, { save: false, savePage: false })
        if (out.stale || out.result.reason === "end") return null
        const page = out.pages[0]
        if (page) {
          // The runner rejects reads of stale values and output files
          // before it exposes a page. New unsupported effects also veto it.
          if (
            !out.record?.rows ||
            !out.record.boundary ||
            out.record.risks & ~3 ||
            page.unsupported.length ||
            out.pages.length !== 1
          )
            return null
          const number = page.number + this.#offset
          if (number > view.last + 1) return null
          if (
            number > view.first &&
            edits.every((e) => runner.hasDelivered(e.path, e.end))
          ) {
            pages.begin(number - 1)
            pages.add({ ...page, number }, out.pageLines ?? new Map())
            return await pages.next(
              { first: number - 1, last: number - 1 },
              false
            )
          }
        }
        await turn()
      }
    } finally {
      putBack()
    }
  }
}
