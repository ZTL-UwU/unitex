// Each book runs in one worker, including interrupted and erroneous keystrokes.
import { isMainThread, Worker } from "node:worker_threads"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  loadBookFixture,
  loadNodeEngine,
  instantiateBook,
  runFullWithIndex,
  runCleanOracle,
  compareWithOracle,
  sha256,
  pageDigestOf,
  resolveEngineLayout,
} from "./book-harness.ts"
import { reconstructAuxiliary } from "../src/live-stop.ts"
import { executeEditWithEarlyStop } from "./trial.ts"

interface EditEntry {
  readonly kind: string
  readonly path: string
  readonly start: number
  readonly end: number
  readonly insert: string
  readonly line: number
  readonly station?: number
}

const [engineDir, luaDir, fixturesDir, book = "fpga"] = process.argv.slice(2)
const layout = resolveEngineLayout({
  engineDir,
  luaDir,
  fixturesDir,
  book,
  edits: true,
})
if (!layout) {
  console.log(
    "SKIP prove-r11: supply engine, Lua scripts, fixture directory and book"
  )
  process.exit(0)
}
if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url), {
    argv: process.argv.slice(2),
  })
  worker.on("exit", (code) => {
    process.exitCode = code
  })
} else {
  const engine = await loadNodeEngine(layout)
  const fixture = loadBookFixture(layout.fixturesDir, book, engine.formatBytes)
  const { runner, getLog } = instantiateBook(engine, fixture, {
    draft: true,
    recording: true,
    savePreamble: true,
    slowPageIntervalMs: 0,
    store: { budgetBytes: 4000 * 1048576 },
  })
  const edits = JSON.parse(
    readFileSync(join(layout.fixturesDir, book + "-edits.json"), "utf8")
  ) as EditEntry[]
  if (edits.length !== 555) throw new Error("Expected the 555 R11 edits")
  const sampleSet = new Set([61, 185, 309, 433, edits.length])
  const mainPath = "/doc/" + fixture.main
  const texts = new Map(fixture.texTexts)
  const rawTexts = new Map(texts)
  rawTexts.set(mainPath, texts.get(mainPath)!.slice(fixture.hooksPrefix.length))
  let index = runFullWithIndex(runner, getLog, { saveTicks: false }).index
  const output = process.env.UNITEX_ORACLE_DIR
  let earlyStops = 0
  let fullRuns = 0
  let cancelled = 0
  const settled = new Map(rawTexts)
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!
    const docPath = "/doc/" + e.path
    const prev = rawTexts.get(docPath)!
    const next = prev.slice(0, e.start) + e.insert + prev.slice(e.end)
    rawTexts.set(docPath, next)
    texts.set(docPath, docPath === mainPath ? fixture.hooksPrefix + next : next)
    // Include earlier keystrokes still waiting for convergence.
    const before = settled.get(docPath)!.split("\n")
    const after = next.split("\n")
    let first = 0
    while (first < before.length && before[first] === after[first]) first++
    let last = after.length
    if (before.length === after.length) {
      while (last > first && before[last - 1] === after[last - 1]) last--
    }
    const line = Math.min(first + 1, prev.slice(0, e.start).split("\n").length)
    const settle = sampleSet.has(i + 1) || edits[i + 1]?.path !== e.path
    if (i % 25 === 0 || settle)
      console.log("edit", i + 1, e.kind, line, earlyStops, fullRuns, cancelled)
    const er = executeEditWithEarlyStop(
      runner,
      index,
      texts,
      docPath,
      line,
      getLog,
      {
        retryStale: true,
        maxPages: settle ? undefined : 4,
        lastChangedLine: Math.max(line, last === first ? line : last),
      }
    )
    if (er.staleHit) throw new Error(`Stale read at edit ${i + 1}`)
    if (er.cancelled) {
      cancelled++
      continue
    }
    settled.set(docPath, next)
    index = er.index
    if (er.stoppedEarly) earlyStops++
    else fullRuns++

    if (sampleSet.has(i + 1)) {
      const label = book + "-r11-" + (i + 1)
      if (output) {
        const aux = reconstructAuxiliary(
          index.pages.map((p) => p.page),
          index.closingWrites
        )
        writeFileSync(
          join(output, label + ".json"),
          JSON.stringify([
            {
              ...layout,
              label,
              book,
              texOverrides: [...texts],
              expectedPages: index.pages.map((p) => pageDigestOf(p.page)),
              expectedAux: [...aux].map(([k, v]) => [k, sha256(v)]),
            },
          ])
        )
      } else {
        compareWithOracle(
          index.pages,
          index.closingWrites,
          runCleanOracle(engine, fixture, texts, true, label),
          label
        )
      }
    }
  }
  console.log(
    JSON.stringify({
      book,
      edits: edits.length,
      earlyStops,
      fullRuns,
      cancelled,
      verified: output ? 0 : sampleSet.size,
      ...runner.stats(),
    })
  )
  runner.dispose()
}
