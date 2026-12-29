import {
  compareWithOracle,
  instantiateBook,
  loadNodeEngine,
  resolveEngineLayout,
  runCleanOracle,
  runFullWithIndex,
  type BookFixture,
} from "./book-harness.ts"
import { executeEditWithEarlyStop } from "./trial.ts"

const [engineDir, luaDir, fixturesDir, count = "3000", start = "0"] =
  process.argv.slice(2)
const layout = resolveEngineLayout({ engineDir, luaDir, fixturesDir })
if (!layout) {
  console.log("SKIP prove-small: supply engine, Lua and fixture directories")
  process.exit(0)
}
const engine = await loadNodeEngine(layout)
const main = "/doc/main.tex",
  sub = "/doc/a.tex"
const tex = String.raw
const header = tex`\catcode123=1 \catcode125=2
\directlua{tex.enableprimitives("",tex.extraprimitives())}
\outputmode=1 \setrandomseed 104
\directlua{lists=dofile("page-list.lua")}
\immediate\openout1=data.out
`
function fixture(files: Map<string, string>): BookFixture {
  return {
    name: "small",
    main: "main.tex",
    ini: true,
    env: { HOME: "/home/user", TEXINPUTS: ".", TEXMFCNF: "/doc" },
    sizes: new Map(),
    hooksPrefix: "",
    texTexts: files,
    assets: new Map([...files.keys()].map((p) => [p, new Uint8Array()])),
  }
}
let stops = 0,
  reused = 0,
  edits = 0
let failing: string[] = []
function check(seed: number, limit = 8) {
  const history: string[] = []

  let state = (seed + 1) * 8191
  const rand = (n: number) =>
    ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) >>> 8) % n
  const size = Math.min(limit, 5 + rand(4))
  const variant = seed % 6
  const first = String(1 + rand(4)),
    second = String(6 + rand(3))
  const define = (s: string) => tex`\gdef\foo{${s}}`
  const lines = Array.from({ length: size }, (_, i) =>
    i === 0 ? (variant === 1 ? tex`\input a.tex ` : define(first)) : ""
  )
  const files = new Map<string, string>()
  if (variant === 1) files.set(sub, define(first) + "\n\\endinput\n% a\n% b\n")
  const widths = lines.map(() => String(1 + rand(9)))
  if (variant === 1) widths[0] = "\\foo "
  const extra = "/doc/b.tex"
  const probe = tex`\directlua{local f=io.open("b.tex","r") local n=0 if f then n=tonumber(f:read("*l")) f:close() end tex.count[31]=n}`
  const write = (n: string) =>
    tex`\immediate\openout2=tmp.out \immediate\write2{${n}}\immediate\closeout2`
  if (variant === 3) {
    files.set(sub, define(first) + "\n")
    files.set(extra, "3\n")
    lines[1] = lines[size - 2] = tex`\input a.tex `
    lines[2] = probe
    widths[1] = widths[size - 2] = "\\foo "
    widths[2] = "\\number\\count31 "
  } else if (variant === 4) {
    lines[1] = probe
    widths[1] = "\\number\\count31 "
  } else if (variant === 5) {
    lines[1] = write(first)
    lines[size - 2] = probe.replace("b.tex", "tmp.out")
    widths[size - 2] = "\\number\\count31 "
  }
  const counters = lines.map(() => 1 + rand(9))
  const text = () =>
    header +
    lines
      .map(
        (setup, i) => tex`${setup}
\count30=${counters[i]} \immediate\write1{p${i + 1}=\the\count30}
\setbox2=\hbox{\vrule width ${widths[i]}pt height \number\count30 pt}
\setbox0=\hbox{\pdfextension dest name {p${i + 1}} xyz\pdfextension startlink goto name {p1}\copy2\pdfextension endlink}
\directlua{tex.host_list(lists.page(tex.box[0],${i + 1}),0,false)}\shipout\box0
`
      )
      .join("") +
    "\\immediate\\closeout1\\end\n"
  files.set(main, text())
  history.push(JSON.stringify([...files]))
  const initial = fixture(new Map(files))
  const { runner, getLog } = instantiateBook(engine, initial, {
    draft: true,
    savePreamble: true,
    slowPageIntervalMs: 0,
  })
  let kept = new Set<number>()
  try {
    let index = runFullWithIndex(runner, getLog).index
    const edit = (other?: string) => {
      const before = files.get(main)!.split("\n")
      files.set(main, text())
      history.push(JSON.stringify([...files]))
      const after = files.get(main)!.split("\n")
      const diff = after.findIndex((v, i) => before[i] !== v)
      const path = diff === -1 ? other! : main
      const r = executeEditWithEarlyStop(
        runner,
        index,
        files,
        path,
        diff === -1 ? 1 : diff + 1,
        getLog,
        { retryStale: true, additional: other && diff !== -1 ? [other] : [] }
      )
      if (r.staleHit) throw Error("unresolved stale read")
      edits++
      if (r.stoppedEarly) stops++
      if (kept.has(r.resumedCheckpointId)) reused++
      index = r.index
      kept = new Set(
        r.stoppedEarly
          ? index.pages.slice(r.stopPage).map((p) => p.checkpointId)
          : []
      )
      compareWithOracle(
        index.pages,
        index.closingWrites,
        runCleanOracle(engine, fixture(files), files),
        "seed " + seed
      )
    }
    if (variant === 1) {
      files.set(sub, define(first) + "\n\\endinput\n")
      widths[1] = "11"
      edit(sub)
      files.set(sub, define(second) + "\n\\endinput\n")
      edit(sub)
    } else if (variant === 2) {
      lines[1] = "% added\n" + define(second)
      edit()
      widths[size - 2] = "11"
      edit()
      lines[1] = define(first)
      edit()
    } else if (variant === 3) {
      files.set(extra, "8\n")
      edit(extra)
      files.set(sub, define(second) + "\n")
      edit(sub)
      widths[3] = "12"
      files.set(extra, "9\n")
      edit(extra)
    } else if (variant === 4) {
      files.set(extra, second + "\n")
      edit(extra)
      files.delete(extra)
      edit(extra)
      files.set(extra, first + "\n")
      edit(extra)
    } else if (variant === 5) {
      lines[1] = write(second)
      edit()
      lines[1] = write(first)
      edit()
    } else {
      lines[1] = define(second)
      edit()
      lines[size - 3] = define(second)
      edit()
    }
    for (let i = 0, n = rand(3); i < n; i++) {
      const at = rand(size - 1)
      counters[at] = counters[at]! + 1
      edit()
    }
    widths[size - 1] = "\\foo "
    edit()
  } catch (e) {
    failing = history
    throw e
  } finally {
    runner.dispose()
  }
}
for (let i = Number(start); i < Number(start) + Number(count); i++) {
  try {
    check(i)
  } catch (error) {
    for (let n = 5; n < 8; n++) {
      try {
        check(i, n)
      } catch {
        break
      }
    }
    console.error("seed", i, "smallest failing inputs", failing)
    throw error
  }
}
if (Number(count) >= 12 && (!stops || !reused))
  throw Error("No early stops or kept restarts")
console.log(JSON.stringify({ start, count, edits, stops, reused }))
