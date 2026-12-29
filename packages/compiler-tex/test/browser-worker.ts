import { requirePageList, requirePageOrder } from "./oracle.ts"
import { mountTexmf, PINNED_EPOCH_MS, PINNED_EPOCH_S } from "./mount.ts"
import { withCheckpointFile } from "../src/storage.ts"
import type { StepResult } from "../src/types.ts"
// Browser worker for N2 benchmarks and verification (Prove B, C, timing,
// Firefox/WebKit Prove A).
// Engine scripts (`/luatex.mjs`, `/protocol.mjs`, `/sources.mjs`) are loaded at
// runtime from the local loopback test server so no GPL code is bundled here.
import {
  createCheckpointRunner,
  type CheckpointRunner,
  type TimelineEntry,
} from "../src/runner.ts"
import type {
  EmscriptenFS,
  EngineBindings,
  LiveModule,
  SourceVersion,
  StoreOptions,
  WriteEvent,
} from "../src/types.ts"
import {
  OnlineStopIndex,
  inputStackOf,
  reconstructAuxiliary,
  type IndexedPage,
} from "../src/live-stop.ts"

const decoder = new TextDecoder()
const encoder = new TextEncoder()

interface WorkerMessage {
  probePages?: number
  small?: boolean
  readonly mode:
    | "opening"
    | "opening-ram"
    | "opening-no-gc"
    | "timing-and-b"
    | "memory-c"
    | "prove-a-browser"
    | "no-checkpoint-baseline"
  readonly book: string
  readonly budgetMB?: number
  readonly seed?: number
  readonly sequences?: number
  readonly draft?: boolean
  readonly pageListLua: readonly string[]
}

import {
  findEditSites as findProseSites,
  applySameLineReplacement,
  makeMutatedWord,
  executeEditWithEarlyStop as runEditOnline,
  type EditSite,
} from "./trial.ts"

async function fetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
  return new Uint8Array(await res.arrayBuffer())
}

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? encoder.encode(data) : data
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const buf = await crypto.subtle.digest("SHA-256", copy)
  const arr = new Uint8Array(buf)
  let hex = ""
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i]!.toString(16).padStart(2, "0")
  }
  return hex
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)
  return +sorted[idx]!.toFixed(2)
}

async function setupBook(
  bookName: string,
  options: {
    draft: boolean
    recording: boolean
    stopCollector?: boolean
    slowPageIntervalMs: number
    pageListLua: readonly string[]
    store?: StoreOptions
  }
) {
  Date.now = () => PINNED_EPOCH_MS

  const dynamicImport = (spec: string) =>
    import(/* @vite-ignore */ spec) as Promise<Record<string, unknown>>

  const [
    liveMod,
    protocolMod,
    sourcesMod,
    wasmBytes,
    formatBytes,
    pagesLuaBytes,
    metaBytes,
    binBytes,
    ...dlBytes
  ] = await Promise.all([
    dynamicImport("/luatex.mjs"),
    dynamicImport("/protocol.mjs"),
    dynamicImport("/sources.mjs"),
    fetchBytes("/luatex.wasm"),
    fetchBytes("/lualatex.fmt"),
    fetchBytes("/pages.lua"),
    fetchBytes(`/${bookName}.json`),
    fetchBytes(`/${bookName}.bin`),
    ...options.pageListLua.map((name) => fetchBytes(`/${name}`)),
  ])

  const createModule = liveMod.default as (
    opts: Record<string, unknown>
  ) => LiveModule
  const bindings: EngineBindings = {
    attach: protocolMod.attach as EngineBindings["attach"],
    marks: protocolMod.marks as EngineBindings["marks"],
    source: sourcesMod.source as EngineBindings["source"],
    move: sourcesMod.move as EngineBindings["move"],
  }

  const meta = JSON.parse(decoder.decode(metaBytes)) as {
    main: string
    env: Record<string, string>
    sizes: [string, number][]
    files: [string, number][]
  }

  const assets = new Map<string, Uint8Array>()
  let at = 0
  for (const [p, n] of meta.files) {
    assets.set(p, binBytes.subarray(at, at + n))
    at += n
  }
  const formatPath = "/texmf-dist/web2c/lualatex.fmt"
  assets.set(formatPath, formatBytes)
  const sizes = new Map<string, number>(meta.sizes)
  sizes.set(formatPath, formatBytes.length)

  const wasmModule = await WebAssembly.compile(wasmBytes as BufferSource)
  let log = ""
  const print = (line: string) => {
    log = (log + "\n" + line).slice(-3000)
  }
  const m = createModule({
    thisProgram: "/usr/bin/luahbtex",
    stdin: () => null,
    print,
    printErr: print,
    instantiateWasm(
      imports: WebAssembly.Imports,
      done: (inst: WebAssembly.Instance, mod: WebAssembly.Module) => void
    ) {
      return done(new WebAssembly.Instance(wasmModule, imports), wasmModule)
    },
    preRun: [
      (mod: LiveModule) => {
        Object.assign(mod.ENV, meta.env, {
          TZ: "UTC",
          SOURCE_DATE_EPOCH: String(PINNED_EPOCH_S),
          FORCE_SOURCE_DATE: "1",
        })
      },
    ],
  })

  const fs = m.FS as EmscriptenFS & Record<string, unknown>
  for (const dir of ["/usr/bin", "/doc", "/home/user", "/var/lib/texmf"]) {
    fs.mkdirTree(dir)
  }
  fs.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
  mountTexmf(fs, sizes, (p) => {
    const b = assets.get(p)
    if (!b) throw new Error(`Missing asset ${p}`)
    return b
  })
  fs.chdir("/doc")
  for (let i = 0; i < options.pageListLua.length; i++) {
    fs.writeFile(options.pageListLua[i]!, dlBytes[i]!)
  }
  fs.writeFile(
    "pages.lua",
    options.stopCollector
      ? 'collectgarbage("stop")\n' + decoder.decode(pagesLuaBytes)
      : pagesLuaBytes
  )

  const hooksPrefix = String.raw`\AddToHook{begindocument/end}{\directlua{dofile("pages.lua")}}`
  const sources = new Map<string, SourceVersion>()
  const texTexts = new Map<string, string>()
  for (const [p, content] of assets) {
    if (!p.startsWith("/doc/")) continue
    const dir = p.slice(0, p.lastIndexOf("/"))
    if (dir) fs.mkdirTree(dir)
    if (p.endsWith(".tex")) {
      const text =
        p === "/doc/" + meta.main
          ? hooksPrefix + decoder.decode(content)
          : decoder.decode(content)
      texTexts.set(p, text)
      const bytes = encoder.encode(text)
      fs.writeFile(p, bytes)
      sources.set(p, bindings.source(bytes))
    } else {
      fs.writeFile(p, content)
      sources.set(p, { byteInput: true, bytes: content.slice(), starts: [] })
    }
  }

  const args = [
    "-no-shell-escape",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-fmt=lualatex",
    ...(options.draft ? ["-draftmode"] : []),
    meta.main,
  ]

  const runner = createCheckpointRunner(m, bindings, sources, {
    args,
    recording: options.recording,
    auxiliary: (p) => p.startsWith("/doc/") && !/\.(pdf|log)$/.test(p),
    slowPageIntervalMs: options.slowPageIntervalMs,
    store: options.store,
  })

  return {
    runner,
    bindings,
    texTexts,
    getLog: () => log,
  }
}

function applyProseEdit(
  texts: Map<string, string>,
  site: EditSite,
  tag: number
) {
  applySameLineReplacement(texts, site, makeMutatedWord(site.originalWord, tag))
}

function runInitial(
  runner: CheckpointRunner,
  getLog: () => string,
  saveCheckpoints: boolean,
  saveTicks: boolean,
  stride = 1,
  limit = Infinity
): {
  allSites: TimelineEntry[]
  index: OnlineStopIndex
  pages: IndexedPage[]
  closingWrites: readonly WriteEvent[]
  totalMs: number
  totalSaveMs: number
  saveTimesMs: number[]
} {
  const allSites: TimelineEntry[] = []
  const pages: IndexedPage[] = []
  let exit: StepResult = { reason: "partial", reasons: [] }
  let closingWrites: readonly WriteEvent[]
  const saveTimesMs: number[] = []
  let totalSaveMs = 0
  const origSave = runner["store"].save.bind(runner["store"])
  runner["store"].save = (opts) => {
    const t0 = performance.now()
    const res = origSave(opts)
    const dt = performance.now() - t0
    totalSaveMs += dt
    if (res.saved && opts.kind === "page") saveTimesMs.push(dt)
    return res
  }

  const tStart = performance.now()
  try {
    for (;;) {
      const out = runner.step({
        saveCheckpoints,
        savePages: pages.length % stride === 0,
        saveTicks,
        recordOnTimeline: saveCheckpoints,
      })
      if (out.pages.length > 0) {
        const p = out.pages[0]!
        if (p.number % 50 === 0)
          console.log(JSON.stringify({ page: p.number, ...runner.stats() }))
        const cpId = out.checkpoint?.saved ? out.checkpoint.id! : -1
        allSites.push({
          id: cpId,
          kind: "page",
          pageNumber: p.number,
          linesRead: out.pageLines!,
        })
        const host = runner.inputState(cpId === -1 ? undefined : cpId)
        pages.push({
          number: p.number,
          checkpointId: cpId,
          page: p,
          record: out.record ?? { risks: 0, streams: [] },
          openStack: host ? inputStackOf(host) : [],
        })
      }
      if (pages.length >= limit) {
        closingWrites = []
        break
      }
      if (out.result.reason === "end") {
        if (out.result.status) {
          throw new Error(`Exit ${out.result.status}:\n${getLog()}`)
        }
        exit = out.result
        closingWrites = out.result.writes ?? []
        break
      }
    }
  } finally {
    runner["store"].save = origSave
  }
  const totalMs = performance.now() - tStart
  return {
    allSites,
    index: new OnlineStopIndex(pages, closingWrites, exit, runner.sources),
    pages,
    closingWrites,
    totalMs,
    totalSaveMs,
    saveTimesMs,
  }
}

async function digestIndex(index: OnlineStopIndex): Promise<{
  pages: { number: number; glyphs: string; links: string }[]
  aux: [string, string][]
}> {
  const pages: { number: number; glyphs: string; links: string }[] = []
  requirePageOrder(index.pages)
  requirePageOrder(index.pages.map((p) => p.page))
  for (const p of index.pages) {
    pages.push({
      number: p.number,
      glyphs: await sha256Hex(requirePageList(p.page)),
      links: await sha256Hex(
        JSON.stringify([p.page.links, p.page.destinations])
      ),
    })
  }
  const auxMap = reconstructAuxiliary(
    index.pages.map((p) => p.page),
    index.closingWrites
  )
  const aux: [string, string][] = []
  for (const [k, v] of auxMap) aux.push([k, await sha256Hex(v)])
  return { pages, aux }
}

self.onmessage = async ({ data }: { data: WorkerMessage }) => {
  try {
    const budgetBytes = (data.budgetMB ?? 224) * 1024 * 1024
    const draft = data.draft ?? true
    let seed = (data.seed ?? 20261228) >>> 0
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }

    if (data.mode === "no-checkpoint-baseline") {
      const ctx = await setupBook(data.book, {
        draft,
        recording: true,
        slowPageIntervalMs: 0,
        pageListLua: data.pageListLua,
      })
      const init = runInitial(ctx.runner, ctx.getLog, false, false)
      ctx.runner.dispose()
      self.postMessage({
        ok: true,
        book: data.book,
        pages: init.pages.length,
        totalMs: +init.totalMs.toFixed(1),
      })
      return
    }

    await withCheckpointFile(async (file) => {
      if (!file && data.mode !== "opening-ram")
        throw new Error("Scratch file unavailable in browser trial")
      if (data.mode === "timing-and-b" || data.mode.startsWith("opening")) {
        const ctx = await setupBook(data.book, {
          draft,
          recording: true,
          slowPageIntervalMs: 25,
          pageListLua: data.pageListLua,
          stopCollector: data.mode === "opening-no-gc",
          store: {
            budgetBytes,
            file: data.mode === "opening-ram" ? undefined : file,
          },
        })
        const init = runInitial(
          ctx.runner,
          ctx.getLog,
          true,
          true,
          budgetBytes <= 160 * 1048576 ? 3 : 2,
          data.probePages
        )
        const totalPages = init.pages.length
        const sites = findProseSites(
          ctx.runner,
          ctx.texTexts,
          totalPages,
          init.allSites
        )

        if (data.mode.startsWith("opening")) {
          self.postMessage({
            ok: true,
            book: data.book,
            pages: totalPages,
            sites: sites.length,
            saved: init.saveTimesMs.length,
            openTotalMs: init.totalMs,
            saveMedian: percentile(init.saveTimesMs, 0.5),
            saveP95: percentile(init.saveTimesMs, 0.95),
            ...ctx.runner.stats(),
          })
          return
        }
        // Collect surviving page checkpoints for nearby & far restore timings
        const survivingPages = init.pages.filter((p) =>
          ctx.runner.info(p.checkpointId)
        )
        const nearRestoreMs: number[] = []
        const farRestoreMs: number[] = []

        // 40 nearby restores (1..5 pages away)
        let curIdx = Math.floor(survivingPages.length / 2)
        ctx.runner.restore(survivingPages[curIdx]!.checkpointId)
        for (let i = 0; i < 40; i++) {
          const nearby = survivingPages.filter(({ number }) => {
            const d = Math.abs(number - survivingPages[curIdx]!.number)
            return d > 0 && d <= 5
          })
          if (!nearby.length) throw new Error("No nearby checkpoint")
          const nextIdx = survivingPages.indexOf(nearby[rand(nearby.length)]!)
          const t0 = performance.now()
          ctx.runner.restore(survivingPages[nextIdx]!.checkpointId)
          nearRestoreMs.push(performance.now() - t0)
          curIdx = nextIdx
        }

        // 40 far restores (>= 20 pages away)
        for (let i = 0; i < 40; i++) {
          const distant = survivingPages.filter(
            ({ number }) =>
              Math.abs(number - survivingPages[curIdx]!.number) >= 20
          )
          if (!distant.length) throw new Error("No distant checkpoint")
          const nextIdx = survivingPages.indexOf(distant[rand(distant.length)]!)
          const t0 = performance.now()
          ctx.runner.restore(survivingPages[nextIdx]!.checkpointId)
          farRestoreMs.push(performance.now() - t0)
          curIdx = nextIdx
        }

        if (data.probePages) {
          self.postMessage({
            ok: true,
            pages: init.pages.length,
            open: init.totalMs,
            savePerPage: init.totalSaveMs / init.pages.length,
            save95: percentile(init.saveTimesMs, 0.95),
            near95: percentile(nearRestoreMs, 0.95),
            far95: percentile(farRestoreMs, 0.95),
            ...ctx.runner.stats(),
          })
          return
        }
        // Prove B: 40 random cursor jumps (near & far) BEFORE edits
        const jumpAllMs: number[] = []
        const jumpNearMs: number[] = []
        const jumpFarMs: number[] = []
        let exactJumps = 0
        let prevJumpPage = survivingPages[curIdx]!.number

        const jump = (count: number) => {
          for (let i = 0; i < count; i++) {
            const choices = sites.filter(({ page }) => {
              const d = Math.abs(page - prevJumpPage)
              return i % 2 ? d > 0 && d <= 5 : d >= 20
            })
            if (!choices.length) throw new Error("No suitable jump target")
            const site = choices[rand(choices.length)]!
            const res = ctx.runner.prepareCursor({
              path: site.path,
              line: site.line,
              mode: "line",
            })
            jumpAllMs.push(res.totalMs)
            ;(i % 2 ? jumpNearMs : jumpFarMs).push(res.totalMs)
            if (res.exact) exactJumps++
            else
              console.error("inexact", site.path, site.line, res.deliveredLine)
            prevJumpPage = site.page
          }
        }
        jump(40)
        // Perform 5 edits with early stops, then 20 more random cursor jumps AFTER edits
        let index = init.index
        for (let e = 0; e < 5; e++) {
          const site = sites[rand(sites.length)]!
          applyProseEdit(ctx.texTexts, site, 100 + e)
          const er = runEditOnline(
            ctx.runner,
            index,
            ctx.texTexts,
            site.path,
            site.line,
            ctx.getLog
          )
          if (er.staleHit) throw new Error("Stale read in edit trial")
          index = er.index
          prevJumpPage = er.stopPage
        }
        jump(20)
        const stats = ctx.runner.stats()
        ctx.runner.dispose()
        self.postMessage({
          ok: true,
          book: data.book,
          pages: totalPages,
          openTotalMs: +init.totalMs.toFixed(1),
          savePerPageMs: +(init.totalSaveMs / totalPages).toFixed(2),
          saveMedMs: percentile(init.saveTimesMs, 0.5),
          saveP95Ms: percentile(init.saveTimesMs, 0.95),
          nearRestoreMedMs: percentile(nearRestoreMs, 0.5),
          nearRestoreP95Ms: percentile(nearRestoreMs, 0.95),
          farRestoreMedMs: percentile(farRestoreMs, 0.5),
          farRestoreP95Ms: percentile(farRestoreMs, 0.95),
          jumpCount: jumpAllMs.length,
          jumpExact: exactJumps,
          jumpMedMs: percentile(jumpAllMs, 0.5),
          jumpP95Ms: percentile(jumpAllMs, 0.95),
          jumpMaxMs: percentile(jumpAllMs, 1),
          jumpNearMedMs: percentile(jumpNearMs, 0.5),
          jumpNearP95Ms: percentile(jumpNearMs, 0.95),
          jumpFarMedMs: percentile(jumpFarMs, 0.5),
          jumpFarP95Ms: percentile(jumpFarMs, 0.95),
          diskMiB: +(stats.diskBytes / 1048576).toFixed(1),
          storeTotalMB: +(stats.totalBytes / 1048576).toFixed(1),
          checkpointsRetained: stats.checkpointCount,
          thinned: stats.thinnedCount,
        })
        return
      }

      if (data.mode === "memory-c") {
        const ctx = await setupBook(data.book, {
          draft,
          recording: true,
          slowPageIntervalMs: 25,
          pageListLua: data.pageListLua,
          store: { budgetBytes, file },
        })
        const init = runInitial(
          ctx.runner,
          ctx.getLog,
          true,
          true,
          budgetBytes <= 160 * 1048576 ? 3 : 2,
          data.probePages
        )
        const totalPages = init.pages.length
        const sites = findProseSites(
          ctx.runner,
          ctx.texTexts,
          totalPages,
          init.allSites
        )
        let index = init.index
        let earlyStops = 0
        const jumpTimes: number[] = []
        const editTimes: number[] = []

        if (sites.length < 100) throw new Error("Fewer than 100 distinct edits")
        const unused = sites.slice()
        let exactJumps = 0
        for (let i = 0; i < 100; i++) {
          if (i % 10 === 0)
            console.log(JSON.stringify({ edit: i, ...ctx.runner.stats() }))
          const site = unused.splice(rand(unused.length), 1)[0]!
          applyProseEdit(ctx.texTexts, site, 200 + i)
          const t0 = performance.now()
          const er = runEditOnline(
            ctx.runner,
            index,
            ctx.texTexts,
            site.path,
            site.line,
            ctx.getLog
          )
          if (er.staleHit) throw new Error("Stale read in edit trial")
          index = er.index
          if (er.stoppedEarly) earlyStops++
          editTimes.push(performance.now() - t0)

          if (i % 2 === 1) {
            const jSite = sites[rand(sites.length)]!
            const jr = ctx.runner.prepareCursor({
              path: jSite.path,
              line: jSite.line,
              mode: "line",
            })
            if (jr.exact) exactJumps++
            jumpTimes.push(jr.totalMs)
          }
        }

        const stats = ctx.runner.stats()
        ctx.runner.dispose()
        self.postMessage({
          ok: true,
          book: data.book,
          pages: totalPages,
          edits: 100,
          earlyStops,
          jumps: jumpTimes.length,
          editMedMs: percentile(editTimes, 0.5),
          editP95Ms: percentile(editTimes, 0.95),
          exactJumps,
          jumpMedMs: percentile(jumpTimes, 0.5),
          jumpP95Ms: percentile(jumpTimes, 0.95),
          diskMiB: +(stats.diskBytes / 1048576).toFixed(1),
          storeTotalMB: +(stats.totalBytes / 1048576).toFixed(1),
          deadReclaimedMB: +(stats.deadReclaimedBytes / 1048576).toFixed(1),
          thinned: stats.thinnedCount,
          checkpointsRetained: stats.checkpointCount,
        })
        return
      }

      if (data.mode === "prove-a-browser") {
        const small = data.small
        const seqCount = data.sequences ?? 6
        const ctx = await setupBook(data.book, {
          draft,
          recording: true,
          slowPageIntervalMs: 25,
          pageListLua: data.pageListLua,
          store: {
            budgetBytes,
            file,
            maxFileBytes: small ? 840 * 1048576 : undefined,
          },
        })
        const init = runInitial(
          ctx.runner,
          ctx.getLog,
          true,
          false,
          small ? 48 : 4
        )
        const totalPages = init.pages.length
        const candidates = findProseSites(
          ctx.runner,
          ctx.texTexts,
          totalPages,
          init.allSites
        )
        // On low-quota profiles sample the first prose lines following
        // a saved page to limit additional checkpoints during replay.
        const sites = small
          ? candidates.filter((s) => (s.page - 2) % 48 < 6)
          : candidates
        const third1 = sites.filter(
          (s) => s.page <= Math.floor(totalPages * 0.35)
        )
        const third2 = sites.filter(
          (s) =>
            s.page >= Math.floor(totalPages * 0.38) &&
            s.page <= Math.floor(totalPages * 0.68)
        )
        const third3 = sites.filter(
          (s) => s.page >= Math.floor(totalPages * 0.72)
        )

        if (!third1.length || !third2.length || !third3.length)
          throw new Error("Insufficient edit sites after thinning")
        let index = init.index
        let totalStops = 0
        const samples: {
          seq: number
          texOverrides: [string, string][]
          pages: { number: number; glyphs: string; links: string }[]
          aux: [string, string][]
        }[] = []

        let reused = 0
        for (let s = 0; s < seqCount; s++) {
          let suffix = new Set<number>()
          let stops = 0
          const before = reused
          const picks = [
            third1[rand(third1.length)]!,
            third2[rand(third2.length)]!,
            third3[rand(third3.length)]!,
          ]
          for (let k = 0; k < picks.length; k++) {
            const site = picks[k]!
            applyProseEdit(ctx.texTexts, site, s * 17 + k * 5 + 1)
            const er = runEditOnline(
              ctx.runner,
              index,
              ctx.texTexts,
              site.path,
              site.line,
              ctx.getLog
            )
            if (er.staleHit) throw new Error("Stale read in edit trial")
            index = er.index
            if (suffix.has(er.resumedCheckpointId)) reused++
            suffix.clear()
            if (er.stoppedEarly) {
              totalStops++
              stops++
              suffix = new Set(
                index.pages.slice(er.stopPage + 4).map((p) => p.checkpointId)
              )
            }
          }
          if (stops < 2 || reused === before)
            throw new Error("Missing suffix reuse or stops")
          {
            const dig = await digestIndex(index)
            samples.push({
              seq: s + 1,
              texOverrides: [...ctx.texTexts.entries()],
              pages: dig.pages,
              aux: dig.aux,
            })
          }
        }

        const stats = ctx.runner.stats()
        ctx.runner.dispose()
        self.postMessage({
          ok: true,
          book: data.book,
          sequences: seqCount,
          totalEdits: seqCount * 3,
          totalStops,
          reused,
          diskMiB: +(stats.diskBytes / 1048576).toFixed(1),
          storeTotalMB: +(stats.totalBytes / 1048576).toFixed(1),
          samples,
        })
        return
      }

      throw new Error(`Unknown mode ${String(data.mode)}`)
    })
  } catch (err) {
    self.postMessage({
      ok: false,
      error:
        err instanceof Error
          ? `${err.message}\n${err.stack ?? ""}`
          : String(err),
    })
  }
}
