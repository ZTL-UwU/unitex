// Prove A: Reuse kept checkpoints across early stops on FPGA, Thesis, and HoTT.
//
// Usage:
//   node packages/compiler-tex/test/prove-a.ts <engineDir> <texDir> <fixturesDir> <book> [sequences=40] [seed=20261228] [workers=4]
//
// Trusts only risk bits 1 and 2 (host/package Lua and callbacks) on these three
// fixed books, with the host policy specified for these trials.
import { variedChain, type Transaction } from "./varied.ts"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  compareWithOracle,
  instantiateBook,
  loadBookFixture,
  loadNodeEngine,
  makeTextSource,
  pageDigestOf,
  resolveEngineLayout,
  runCleanOracle,
  runFullWithIndex,
  sha256,
  type BookFixture,
  type LoadedEngine,
} from "./book-harness.ts"
import { reconstructAuxiliary, type IndexedPage } from "../src/live-stop.ts"
import {
  findEditSites,
  applySameLineReplacement,
  makeMutatedWord,
  executeEditWithEarlyStop,
  splitLines,
  type EditSite,
} from "./trial.ts"
import type { SourceVersion, WriteEvent } from "../src/types.ts"

const [
  engineArg,
  luaArg,
  fixturesArg,
  bookName = "fpga",
  seqArg,
  seedArg,
  workersArg,
] = process.argv.slice(2)
const layout = resolveEngineLayout({
  engineDir: engineArg,
  luaDir: luaArg,
  fixturesDir: fixturesArg,
  book: bookName,
})
if (!layout) {
  console.log(
    "SKIP prove-a: provide <engineDir> <luaDir> <fixturesDir> <book> or set UNITEX_TEX_ENGINE_DIR and UNITEX_TEX_FIXTURES_DIR"
  )
  process.exit(0)
}

const varied = !!process.env.UNITEX_VARIANTS
const sequences = Number(seqArg) || (varied ? 20 : 40)
const baseSeed = Number(seedArg) || 20261228
const parallelWorkers = Number(workersArg) || 4

async function verifyJobsInParallel(
  jobs: readonly unknown[],
  workers: number
): Promise<void> {
  const tmpDir = mkdtempSync(join(tmpdir(), "unitex-prove-a-"))
  const workerScript = join(import.meta.dirname, "clean-oracle-worker.ts")
  try {
    const chunks: unknown[][] = Array.from(
      { length: Math.min(workers, jobs.length) },
      () => []
    )
    for (let i = 0; i < jobs.length; i++) {
      chunks[i % chunks.length]!.push(jobs[i]!)
    }
    await Promise.all(
      chunks.map((chunk, idx) => {
        const jobPath = join(tmpDir, `chunk-${idx}.json`)
        writeFileSync(jobPath, JSON.stringify(chunk))
        return new Promise<void>((resolveP, rejectP) => {
          const child = spawn(process.execPath, [workerScript, jobPath], {
            stdio: ["ignore", "pipe", "pipe"],
          })
          let stderr = ""
          child.stderr.on("data", (d) => (stderr += String(d)))
          child.on("close", (code) => {
            if (code === 0) resolveP()
            else
              rejectP(
                new Error(`Oracle worker ${idx} failed (${code}):\n${stderr}`)
              )
          })
        })
      })
    )
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function runStaleMacroBookCheck(
  engine: LoadedEngine,
  fixture: BookFixture,
  sites: readonly EditSite[]
): Promise<{
  changedMacroSafeRestart: boolean
  failedLookupSafeRestart: boolean
}> {
  const earlySite = sites.find((s) => s.page >= 3 && s.page <= 20) ?? sites[0]!
  const lateSite =
    sites.find((s) => s.page >= Math.floor(sites.at(-1)!.page * 0.6)) ??
    sites.at(-1)!

  const insertOnLine = (
    texts: Map<string, string>,
    site: EditSite,
    snippet: string
  ) => {
    const lines = splitLines(texts.get(site.path)!)
    const raw = lines[site.line - 1]!
    lines[site.line - 1] = raw + snippet
    texts.set(site.path, lines.join("\n"))
  }

  // --- Case 3A: Change a macro nobody reads later, stop, then read it behind the stop ---
  const baseTextsA = new Map<string, string>(fixture.texTexts)
  insertOnLine(baseTextsA, earlySite, String.raw`\gdef\unitexDormantA{OLDVAL}`)

  const instA = instantiateBook(engine, fixture, {
    texOverrides: baseTextsA,
    store: { budgetBytes: 3000 * 1048576 },
    draft: true,
    recording: true,
    slowPageIntervalMs: 0,
  })
  const initialA = runFullWithIndex(instA.runner, instA.getLog, {
    saveTicks: false,
  })

  // Edit 1: change OLDVAL -> NEWVAL at earlySite (nobody reads it yet -> stops early!)
  const editedTextsA1 = new Map<string, string>(fixture.texTexts)
  insertOnLine(
    editedTextsA1,
    earlySite,
    String.raw`\gdef\unitexDormantA{NEWVAL}`
  )
  const r1 = executeEditWithEarlyStop(
    instA.runner,
    initialA.index,
    editedTextsA1,
    earlySite.path,
    earlySite.line,
    instA.getLog
  )
  if (!r1.stoppedEarly || r1.stopPage >= lateSite.page - 2) {
    throw new Error(
      `Stale macro Case 3A Edit 1 did not stop before lateSite (stopped=${r1.stoppedEarly}, stopPage=${r1.stopPage}, late=${lateSite.page})`
    )
  }

  // Edit 2: use \unitexDormantA at lateSite (far behind the stop!)
  const editedTextsA2 = new Map<string, string>(editedTextsA1)
  insertOnLine(editedTextsA2, lateSite, String.raw` \unitexDormantA`)

  const probeA = executeEditWithEarlyStop(
    instA.runner,
    r1.index,
    editedTextsA2,
    lateSite.path,
    lateSite.line,
    instA.getLog
  )
  if (!probeA.staleHit) {
    throw new Error("Stale macro Case 3A failed to detect stale read!")
  }

  const checkA = instA.runner.checkStaleReads(probeA.resumedCheckpointId, {
    rows: [{ key: "unitexDormantA", flags: 1 }],
  })
  if (checkA.ok) throw new Error("Expected a stale macro")
  // Clean oracle for Case 3A final source
  const oracleA = runCleanOracle(engine, fixture, editedTextsA2, true)

  const sourcesA2 = new Map<string, SourceVersion>(instA.runner.sources)
  for (const [p, t] of editedTextsA2) {
    sourcesA2.set(p, makeTextSource(instA.runner.bindings, t))
  }
  instA.runner.restore(checkA.safeRestartId, { sources: sourcesA2 })
  const restartInfoA = instA.runner.info(checkA.safeRestartId)!
  const restartPagesA: IndexedPage[] = [
    ...r1.index.pages.slice(0, restartInfoA.pageNumber),
  ]
  let restartClosingA: readonly WriteEvent[]
  for (;;) {
    const out = instA.runner.step({
      saveCheckpoints: false,
      saveTicks: false,
      recordOnTimeline: false,
    })
    if (out.pages.length > 0) {
      const p = out.pages[0]!
      restartPagesA.push({
        number: p.number,
        checkpointId: -1,
        page: p,
        record: out.record!,
        openStack: [],
      })
    }
    if (out.result.reason === "end") {
      restartClosingA = out.result.writes ?? []
      break
    }
  }
  compareWithOracle(
    restartPagesA,
    restartClosingA,
    oracleA,
    `${fixture.name} stale-3A-restart`
  )
  instA.runner.dispose()

  // --- Case 3B: Failed lookup (\ifcsname) for newly defined dormant macro ---
  const instB = instantiateBook(engine, fixture, {
    store: { budgetBytes: 3000 * 1048576 },
    draft: true,
    recording: true,
    slowPageIntervalMs: 0,
  })
  const initialB = runFullWithIndex(instB.runner, instB.getLog, {
    saveTicks: false,
  })

  const editedTextsB1 = new Map<string, string>(fixture.texTexts)
  insertOnLine(
    editedTextsB1,
    earlySite,
    String.raw`\gdef\unitexDormantNew{FOUND}`
  )
  const rb1 = executeEditWithEarlyStop(
    instB.runner,
    initialB.index,
    editedTextsB1,
    earlySite.path,
    earlySite.line,
    instB.getLog
  )
  if (!rb1.stoppedEarly || rb1.stopPage >= lateSite.page - 2) {
    throw new Error(
      `Stale lookup Case 3B Edit 1 did not stop before lateSite (stopped=${rb1.stoppedEarly}, stopPage=${rb1.stopPage})`
    )
  }

  const editedTextsB2 = new Map<string, string>(editedTextsB1)
  insertOnLine(
    editedTextsB2,
    lateSite,
    String.raw` \ifcsname unitexDormantNew\endcsname YES\else NO\fi`
  )
  const probeB = executeEditWithEarlyStop(
    instB.runner,
    rb1.index,
    editedTextsB2,
    lateSite.path,
    lateSite.line,
    instB.getLog
  )
  if (!probeB.staleHit) {
    throw new Error("Stale lookup Case 3B failed to detect failed lookup!")
  }
  const checkB = instB.runner.checkStaleReads(probeB.resumedCheckpointId, {
    missing: ["unitexDormantNew"],
  })
  if (checkB.ok) throw new Error("Expected a stale lookup")
  const oracleB = runCleanOracle(engine, fixture, editedTextsB2, true)
  const sourcesB2 = new Map<string, SourceVersion>(instB.runner.sources)
  for (const [p, t] of editedTextsB2) {
    sourcesB2.set(p, makeTextSource(instB.runner.bindings, t))
  }
  instB.runner.restore(checkB.safeRestartId, { sources: sourcesB2 })
  const restartInfoB = instB.runner.info(checkB.safeRestartId)!
  const restartPagesB: IndexedPage[] = [
    ...rb1.index.pages.slice(0, restartInfoB.pageNumber),
  ]
  let restartClosingB: readonly WriteEvent[]
  for (;;) {
    const out = instB.runner.step({
      saveCheckpoints: false,
      saveTicks: false,
      recordOnTimeline: false,
    })
    if (out.pages.length > 0) {
      const p = out.pages[0]!
      restartPagesB.push({
        number: p.number,
        checkpointId: -1,
        page: p,
        record: out.record!,
        openStack: [],
      })
    }
    if (out.result.reason === "end") {
      restartClosingB = out.result.writes ?? []
      break
    }
  }
  compareWithOracle(
    restartPagesB,
    restartClosingB,
    oracleB,
    `${fixture.name} stale-3B-restart`
  )
  instB.runner.dispose()

  return {
    changedMacroSafeRestart: true,
    failedLookupSafeRestart: true,
  }
}

// --- Main execution ---
const engine = await loadNodeEngine(layout)
const fixture = loadBookFixture(
  layout.fixturesDir,
  bookName,
  engine.formatBytes
)

const t0 = performance.now()
const inst = instantiateBook(engine, fixture, {
  store: { budgetBytes: 3000 * 1048576 },
  draft: true,
  recording: true,
  slowPageIntervalMs: 0,
})
const initial = runFullWithIndex(inst.runner, inst.getLog, { saveTicks: false })
const initMs = Math.round(performance.now() - t0)
const totalPages = initial.pages.length
const sites = findEditSites(inst.runner, fixture.texTexts, totalPages)
console.error(
  `[${bookName}] initial run: ${totalPages} pages in ${initMs} ms, found ${sites.length} clean prose sites`
)

if (sites.length < 10) {
  throw new Error(
    `Not enough edit sites found for ${bookName}: ${sites.length}`
  )
}

// Partition sites into 3 tiers (early, middle, late) so each sequence does 3
// chained edits far behind each previous stop!
const third1 = sites.filter((s) => s.page <= Math.floor(totalPages * 0.35))
const third2 = sites.filter(
  (s) =>
    s.page >= Math.floor(totalPages * 0.38) &&
    s.page <= Math.floor(totalPages * 0.68)
)
const third3 = sites.filter((s) => s.page >= Math.floor(totalPages * 0.72))

let seed = baseSeed >>> 0
const rand = (n: number) => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return Math.floor((seed / 2 ** 32) * n)
}

let index = initial.index
const currentTexts = new Map<string, string>(fixture.texTexts)

let totalEdits = 0
let totalEarlyStops = 0
let totalReusedOldBranch = 0
let sequencesWithMultiStops = 0
const oracleJobs: unknown[] = []
const output = process.env.UNITEX_ORACLE_DIR
if (process.env.UNITEX_STALE_ONLY) {
  inst.runner.dispose()
  console.log(await runStaleMacroBookCheck(engine, fixture, sites))
  process.exit(0)
}

function* prose(seq: number): Generator<Transaction> {
  const picks = [
    third1[rand(third1.length)]!,
    third2[rand(third2.length)]!,
    third3[rand(third3.length)]!,
  ]
  for (const [k, site] of picks.entries()) {
    applySameLineReplacement(
      currentTexts,
      site,
      makeMutatedWord(site.originalWord, seq * 17 + k * 5 + 1)
    )
    yield { site }
  }
}

for (let s = 0; (varied ? s : sequencesWithMultiStops) < sequences; s++) {
  if (s >= sequences * 3) throw new Error("Too few successful chains")
  const steps = varied ? variedChain(s, sites, currentTexts, rand) : prose(s)
  let previousSuffix = new Set<number>()
  let previousStop = 0
  let stopsInSeq = 0
  let reusedBehindStopInSeq = 0

  for (const { site, other } of steps) {
    const res = executeEditWithEarlyStop(
      inst.runner,
      index,
      currentTexts,
      site.path,
      site.line,
      inst.getLog,
      {
        retryStale: varied,
        additional: other ? [other.path] : [],
        requireDelivery: other,
      }
    )
    if (res.staleHit) throw Error("Unexpected stale read at sequence " + s)
    index = res.index
    totalEdits++
    if (res.stoppedEarly) {
      totalEarlyStops++
      stopsInSeq++
    }
    if (
      previousSuffix.has(res.resumedCheckpointId) &&
      res.resumedPage >= previousStop + 5
    ) {
      totalReusedOldBranch++
      reusedBehindStopInSeq++
    }
    previousStop = res.stopPage
    previousSuffix = new Set(
      res.stoppedEarly
        ? index.pages.slice(res.stopPage).map((p) => p.checkpointId)
        : []
    )
  }

  if (stopsInSeq >= 2 && reusedBehindStopInSeq >= 1) {
    sequencesWithMultiStops++
  }

  console.error({
    attempt: s + 1,
    stopsInSeq,
    reusedBehindStopInSeq,
    sequencesWithMultiStops,
  })
  const auxMap = reconstructAuxiliary(
    index.pages.map((p) => p.page),
    index.closingWrites
  )
  const expectedAux: [string, string][] = []
  for (const [path, bytes] of auxMap) expectedAux.push([path, sha256(bytes)])

  oracleJobs.push({
    label: `${bookName}-${varied ? "varied" : "seq"}-${s + 1}`,
    engineDir: layout.engineDir,
    luaDir: layout.luaDir,
    adapterDir: layout.adapterDir,
    fixturesDir: layout.fixturesDir,
    book: bookName,
    texOverrides: [...currentTexts.entries()],
    expectedPages: index.pages.map((p) => pageDigestOf(p.page)),
    expectedAux,
  })
  if (output)
    writeFileSync(
      join(output, `${bookName}-${varied ? "varied-" : ""}${s + 1}.json`),
      JSON.stringify(oracleJobs.slice(-1))
    )
}

const incrementalMs = Math.round(performance.now() - t0 - initMs)
const storeStats = inst.runner.stats()
inst.runner.dispose()

console.error(
  `[${bookName}] ${sequences} sequences (${totalEdits} edits, ${totalEarlyStops} stops, ${totalReusedOldBranch} reused-old-branch) in ${incrementalMs} ms; verifying ${oracleJobs.length} clean oracles (${parallelWorkers} workers)...`
)

const tOracle = performance.now()
if (!output) await verifyJobsInParallel(oracleJobs, parallelWorkers)
const oracleMs = Math.round(performance.now() - tOracle)

console.error(`[${bookName}] running Point 3 stale-macro book check...`)
const staleResult =
  !output && bookName === "fpga" && sequences >= 40
    ? await runStaleMacroBookCheck(engine, fixture, sites)
    : null

console.log(
  JSON.stringify({
    book: bookName,
    pages: totalPages,
    sequences,
    sequencesWithMultiStops,
    totalEdits,
    totalEarlyStops,
    totalReusedOldBranch,
    verifiedCleanOracles: output ? 0 : oracleJobs.length,
    staleResult,
    initMs,
    incrementalMs,
    oracleMs,
    storeTotalMB: +(storeStats.totalBytes / 1048576).toFixed(1),
    deadReclaimedMB: +(storeStats.deadReclaimedBytes / 1048576).toFixed(1),
    thinnedCount: storeStats.thinnedCount,
    checkpointsRetained: storeStats.checkpointCount,
  })
)
