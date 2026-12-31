import { afterEach, expect } from "vitest"
import { started } from "../src/program.ts"
import { done, test } from "./session.ts"
import { article, lettersOf, write } from "./setup.ts"
import workerUrl from "./phase-worker.ts?worker&url"

const Real = globalThis.Worker
afterEach(() => {
  globalThis.Worker = Real
})

const pages = Array.from(
  { length: 16 },
  (_, i) => "Text " + i + ".\\newpage"
).join("\n")
const body = (word: string, citations: boolean) =>
  article(
    `${word}.\\newpage\n${pages}\n` +
      (citations
        ? "\\cite{key}.\\bibliographystyle{plain}\\bibliography{refs}"
        : "End.")
  )
const refs =
  "@book{key,author={Author},title={Work},publisher={Press},year=2026}"

for (const phase of [
  "visible page",
  "continuing",
  "waiting",
  "checking",
  "BibTeX",
  "further run",
]) {
  for (const action of ["edit", "cancel", "close"]) {
    test(`${action} during ${phase}, with an export request`, async ({
      open,
    }) => {
      let signal: (() => void) | undefined
      globalThis.Worker = class extends Real {
        constructor(_url: string | URL, options?: WorkerOptions) {
          super(workerUrl, options)
          this.addEventListener("message", (event) => {
            const name = event.data === started ? "BibTeX" : event.data?.phase
            if (event.data?.phase) event.stopImmediatePropagation()
            if (name === phase) signal?.()
          })
        }
      }
      const citations = phase === "BibTeX" || phase === "further run"
      const bench = await open({
        "main.tex": body("Before", false),
        "refs.bib": refs,
      })
      const { session } = bench
      if (phase === "waiting" || phase === "checking")
        expect((await bench.compile()).last).toEqual(done(true))
      session.update(write({ "main.tex": body("Changed", citations) }))
      let interruption: Promise<void> | undefined
      signal = () => {
        signal = undefined
        interruption = (async () => {
          await expect(session.export("pdf")).rejects.toMatchObject({
            data: { reason: "usage" },
          })
          if (action === "edit")
            session.update(write({ "main.tex": body("Newer", citations) }))
          if (action === "close") await session.close()
          else session.cancel()
        })()
      }
      const events = []
      for await (const event of session.compile({ revision: 2 }))
        events.push(event)
      expect(interruption).toBeDefined()
      await interruption
      expect(events.at(-1)?.type).toBe("cancelled")
      if (action === "close") return
      const result = await bench.compile({}, { fullPreview: true })
      expect(result.last).toEqual(done(true))
      const visible = result.previews
        .flatMap((p) => p.pages)
        .filter((p) => p.page === 0)
        .at(-1)!
      expect(lettersOf(visible)).toContain(
        action === "edit" ? "Newer" : "Changed"
      )
    })
  }
}
