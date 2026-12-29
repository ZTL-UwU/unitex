import { requirePageOrder } from "./oracle.ts"
// Browser runner for N2 verification (Prove B, C, timing marks,
// and Firefox/WebKit Prove A) with 2.5 Hz whole-process-tree memory sampling.
//
// Usage:
//   node packages/compiler-tex/test/prove-browser.ts <engineDir> <texDir> <fixturesDir> <browser> <book> <mode> [budgetMB=224] [sequences=6]
//
// Modes:
//   timing-and-b | no-checkpoint-baseline | memory-c | prove-a-browser
import { createServer } from "node:http"
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as playwright from "playwright"
import { build } from "vite"
import {
  loadBookFixture,
  loadNodeEngine,
  resolveEngineLayout,
  runCleanOracle,
} from "./book-harness.ts"
import { ENGINE_FILES } from "./engine-layout.ts"

const [
  engineArg,
  luaArg,
  fixturesArg,
  browserName = "chromium",
  bookName = "fpga",
  mode = "timing-and-b",
  budgetArg,
  seqArg,
] = process.argv.slice(2)

const layout = resolveEngineLayout({
  engineDir: engineArg,
  luaDir: luaArg,
  fixturesDir: fixturesArg,
  book: bookName,
})
if (!layout) {
  console.log(
    "SKIP prove-browser: provide <engineDir> <luaDir> <fixturesDir> <browser> <book> <mode> or set UNITEX_TEX_ENGINE_DIR and UNITEX_TEX_FIXTURES_DIR"
  )
  process.exit(0)
}

// The test profile for WebKit runs out of writable space near 900 MiB.
const requested = Number(budgetArg) || 224
const budgetMB =
  browserName === "webkit" && mode === "prove-a-browser"
    ? Math.min(requested, 1100)
    : requested
const sequences = Number(seqArg) || 6

/**
 * Samples the entire descendant process tree under `rootPid` (excluding
 * `rootPid` itself, which is the Node harness). Reads both Linux
 * `smaps_rollup` (`Pss + SwapPss`) and `status` (`RssAnon`).
 */
function sampleProcessTreeKiB(rootPid: number): {
  pssKiB: number
  rssAnonKiB: number
  processCount: number
} {
  const children = new Map<number, number[]>()
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue
    try {
      const st = readFileSync(`/proc/${pid}/status`, "utf8")
      const ppid = Number(st.match(/PPid:\s+(\d+)/)?.[1] ?? -1)
      let list = children.get(ppid)
      if (!list) {
        list = []
        children.set(ppid, list)
      }
      list.push(Number(pid))
    } catch {
      // Process exited during scan.
    }
  }

  let pssKiB = 0
  let rssAnonKiB = 0
  let processCount = 0
  const stack = [...(children.get(rootPid) ?? [])]
  const seen = new Set<number>()
  while (stack.length > 0) {
    const pid = stack.pop()!
    if (seen.has(pid)) continue
    seen.add(pid)
    for (const c of children.get(pid) ?? []) stack.push(c)
    try {
      const sm = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8")
      const pss = Number(sm.match(/Pss:\s+(\d+)/)?.[1] ?? 0)
      const swapPss = Number(sm.match(/SwapPss:\s+(\d+)/)?.[1] ?? 0)
      pssKiB += pss + swapPss
      const st = readFileSync(`/proc/${pid}/status`, "utf8")
      rssAnonKiB += Number(st.match(/RssAnon:\s+(\d+)/)?.[1] ?? 0)
      processCount++
    } catch {
      // Process exited or kernel thread.
    }
  }
  return { pssKiB, rssAnonKiB, processCount }
}

// Bundle `browser-worker.ts` (MIT `@unitex/compiler-tex` + `live-stop.ts`) into
// a temp dir, leaving engine scripts external so they load at runtime.
const bundleDir = mkdtempSync(join(tmpdir(), "unitex-n2-worker-"))
await build({
  logLevel: "silent",
  build: {
    outDir: bundleDir,
    emptyOutDir: true,
    minify: false,
    target: "es2023",
    lib: {
      entry: join(import.meta.dirname, "browser-worker.ts"),
      formats: ["es"],
      fileName: () => "browser-worker.js",
    },
    rolldownOptions: {
      external: ["/luatex.mjs", "/protocol.mjs", "/sources.mjs"],
    },
  },
})

const allowed = new Map<string, string>([
  ["/browser-worker.js", join(bundleDir, "browser-worker.js")],
  ["/luatex.mjs", join(layout.engineDir, ENGINE_FILES.glue)],
  ["/luatex.wasm", join(layout.engineDir, ENGINE_FILES.wasm)],
  ["/lualatex.fmt", join(layout.engineDir, ENGINE_FILES.format)],
  ["/protocol.mjs", join(layout.adapterDir, ENGINE_FILES.protocol)],
  ["/sources.mjs", join(layout.adapterDir, ENGINE_FILES.sources)],
  ["/pages.lua", join(layout.luaDir, ENGINE_FILES.pagesLua)],
  ...ENGINE_FILES.pageListLua.map(
    (name) => [`/${name}`, join(layout.luaDir, name)] as const
  ),
  [`/${bookName}.json`, join(layout.fixturesDir, `${bookName}.json`)],
  [`/${bookName}.bin`, join(layout.fixturesDir, `${bookName}.bin`)],
  [
    `/${bookName}-edits.json`,
    join(layout.fixturesDir, `${bookName}-edits.json`),
  ],
])

const server = createServer((req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html")
    res.end("<!doctype html>")
    return
  }
  const file = req.url ? allowed.get(req.url) : undefined
  if (!file || !existsSync(file)) {
    res.writeHead(404)
    res.end()
    return
  }
  if (file.endsWith(".mjs") || file.endsWith(".js")) {
    res.setHeader("Content-Type", "text/javascript")
  } else if (file.endsWith(".wasm")) {
    res.setHeader("Content-Type", "application/wasm")
  }
  createReadStream(file).pipe(res)
})

await new Promise<void>((resolveP) => server.listen(0, "127.0.0.1", resolveP))

try {
  const engineType =
    playwright[browserName as "chromium" | "firefox" | "webkit"]
  const pwRun = join(layout.fixturesDir, "pw_run.sh")
  const launchOpts =
    browserName === "webkit" && existsSync(pwRun)
      ? { executablePath: pwRun }
      : {}
  const browser = await engineType.launchPersistentContext(
    join(bundleDir, "profile"),
    launchOpts
  )
  const version = browser.browser()!.version()
  let peakPssKiB = 0
  let peakRssAnonKiB = 0
  let sampleCount = 0
  let stop!: (reason: Error) => void
  const limit = new Promise<never>((_, reject) => {
    stop = reject
  })
  const sampler = setInterval(() => {
    const s = sampleProcessTreeKiB(process.pid)
    sampleCount++
    if (s.pssKiB > peakPssKiB) peakPssKiB = s.pssKiB
    if (s.rssAnonKiB > peakRssAnonKiB) peakRssAnonKiB = s.rssAnonKiB
    const exceeded = s.pssKiB >= 1621 * 1024
    if (exceeded || sampleCount % 25 === 0) {
      console.error({
        sampleCount,
        peakMiB: Math.round(peakPssKiB / 1024),
        nowMiB: Math.round(s.pssKiB / 1024),
        processes: s.processCount,
      })
    }
    if (exceeded) stop(new Error("Browser tree reached the 1.7 GB limit"))
  }, 400)

  async function measure(): Promise<Record<string, unknown>> {
    const page = await browser.newPage()
    page.on("console", (m) => console.error(m.text()))
    const addr = server.address() as { port: number }
    await page.goto(`http://127.0.0.1:${addr.port}/`)
    return (await page.evaluate(
      (msg) =>
        new Promise((resolveP, rejectP) => {
          const worker = new Worker("/browser-worker.js", { type: "module" })
          worker.onmessage = (e) => resolveP(e.data)
          worker.onerror = (e) =>
            rejectP(new Error(`${e.message} ${e.filename}:${e.lineno}`))
          worker.postMessage(msg)
        }),
      {
        mode,
        book: bookName,
        budgetMB,
        sequences,
        draft: true,
        probePages:
          mode === "timing-and-b"
            ? Number(process.env.UNITEX_PROBE_PAGES) || undefined
            : undefined,
        small: browserName === "webkit",
        pageListLua: [...ENGINE_FILES.pageListLua],
      }
    )) as Record<string, unknown>
  }
  let result: Record<string, unknown>
  try {
    result = await Promise.race([measure(), limit])
  } finally {
    clearInterval(sampler)
    await browser.close()
  }

  if (!result.ok) {
    throw new Error(`Browser worker failed: ${String(result.error)}`)
  }

  // Verify any returned samples (for prove-a-browser) against clean Node oracles!
  const samples = result.samples as
    | {
        editIndex?: number
        seq?: number
        texOverrides: [string, string][]
        pages: { number: number; glyphs: string; links: string }[]
        aux: [string, string][]
      }[]
    | undefined

  let verifiedSamples = 0
  const output = process.env.UNITEX_ORACLE_DIR
  if (samples && output) {
    for (const sample of samples) {
      const label = [
        browserName,
        bookName,
        mode,
        sample.editIndex ?? sample.seq,
      ].join("-")
      writeFileSync(
        join(output, label + ".json"),
        JSON.stringify([
          {
            label,
            ...layout,
            book: bookName,
            texOverrides: sample.texOverrides,
            expectedPages: sample.pages,
            expectedAux: sample.aux,
          },
        ])
      )
    }
    result.deferredSamples = samples.length
    delete result.samples
  } else if (samples && samples.length > 0) {
    const nodeEngine = await loadNodeEngine(layout)
    const fixture = loadBookFixture(
      layout.fixturesDir,
      bookName,
      nodeEngine.formatBytes
    )
    for (const sample of samples) {
      const label =
        sample.editIndex !== undefined
          ? `${bookName}-edit-${sample.editIndex}`
          : `${bookName}-seq-${sample.seq}`
      const oracle = runCleanOracle(
        nodeEngine,
        fixture,
        new Map(sample.texOverrides),
        true
      )
      requirePageOrder(oracle.pages)
      requirePageOrder(sample.pages)
      if (oracle.pages.length !== sample.pages.length) {
        throw new Error(
          `${label}: page count mismatch (${sample.pages.length} vs ${oracle.pages.length})`
        )
      }
      for (let i = 0; i < oracle.pages.length; i++) {
        if (sample.pages[i]!.glyphs !== oracle.pages[i]!.glyphs) {
          throw new Error(`${label}: page ${i + 1} glyphs mismatch`)
        }
        if (sample.pages[i]!.links !== oracle.pages[i]!.links) {
          throw new Error(`${label}: page ${i + 1} links/destinations mismatch`)
        }
      }
      const gotAux = new Map(sample.aux)
      const expKeys = [...oracle.auxiliary.keys()].sort()
      const gotKeys = [...gotAux.keys()].sort()
      if (JSON.stringify(expKeys) !== JSON.stringify(gotKeys)) {
        throw new Error(
          `${label}: aux keys mismatch (${gotKeys.join(",")} vs ${expKeys.join(",")})`
        )
      }
      for (const k of expKeys) {
        if (gotAux.get(k) !== oracle.auxiliary.get(k)) {
          throw new Error(`${label}: aux file ${k} mismatch`)
        }
      }
      verifiedSamples++
    }
    delete result.samples
  }

  console.log(
    JSON.stringify({
      browser: browserName,
      version,
      mode,
      budgetMB,
      peakPssMB: +(peakPssKiB / 1024).toFixed(1),
      peakRssAnonMB: +(peakRssAnonKiB / 1024).toFixed(1),
      memorySamples: sampleCount,
      verifiedSamples,
      ...result,
    })
  )
} finally {
  server.close()
  rmSync(bundleDir, { recursive: true, force: true })
}
