import { requirePageOrder } from "./oracle.ts"
// Worker script for verifying a clean run oracle against expected page/aux digests.
import { readFileSync } from "node:fs"
import {
  loadBookFixture,
  loadNodeEngine,
  runCleanOracle,
} from "./book-harness.ts"

interface OracleJob {
  readonly label: string
  readonly engineDir: string
  readonly luaDir: string
  readonly adapterDir: string
  readonly fixturesDir: string
  readonly book: string
  readonly texOverrides: readonly (readonly [string, string])[]
  readonly expectedPages: readonly {
    readonly number: number
    readonly glyphs: string
    readonly links: string
  }[]
  readonly expectedAux: readonly (readonly [string, string])[]
}

const jobFile = process.argv[2]
if (!jobFile) throw new Error("Expected job JSON path")
const jobs = JSON.parse(readFileSync(jobFile, "utf8")) as OracleJob[]
if (jobs.length === 0) process.exit(0)

const first = jobs[0]!
const engine = await loadNodeEngine({
  engineDir: first.engineDir,
  luaDir: first.luaDir,
  adapterDir: first.adapterDir,
  fixturesDir: first.fixturesDir,
})
const fixture = loadBookFixture(
  first.fixturesDir,
  first.book,
  engine.formatBytes
)

for (const job of jobs) {
  const overrides = new Map<string, string>(job.texOverrides)
  const oracle = runCleanOracle(engine, fixture, overrides, true, job.label)
  requirePageOrder(oracle.pages)
  requirePageOrder(job.expectedPages)
  if (oracle.pages.length !== job.expectedPages.length) {
    throw new Error(
      `${job.label}: page count mismatch (${job.expectedPages.length} vs clean ${oracle.pages.length})`
    )
  }
  for (let i = 0; i < oracle.pages.length; i++) {
    const exp = job.expectedPages[i]!
    const got = oracle.pages[i]!
    if (exp.glyphs !== got.glyphs) {
      throw new Error(`${job.label}: page ${i + 1} RTDL glyphs mismatch`)
    }
    if (exp.links !== got.links) {
      throw new Error(`${job.label}: page ${i + 1} links/destinations mismatch`)
    }
  }
  const expAux = new Map<string, string>(job.expectedAux)
  const expKeys = [...expAux.keys()].sort()
  const gotKeys = [...oracle.auxiliary.keys()].sort()
  if (JSON.stringify(expKeys) !== JSON.stringify(gotKeys)) {
    throw new Error(
      `${job.label}: aux file keys mismatch (${expKeys.join(",")} vs ${gotKeys.join(",")})`
    )
  }
  for (const k of expKeys) {
    if (expAux.get(k) !== oracle.auxiliary.get(k)) {
      throw new Error(`${job.label}: aux file ${k} mismatch`)
    }
  }
  console.log(
    JSON.stringify({ ok: true, label: job.label, pages: oracle.pages.length })
  )
}
