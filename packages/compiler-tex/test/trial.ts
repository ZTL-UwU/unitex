import {
  OnlineStopIndex,
  inputStackOf,
  type IndexedPage,
} from "../src/live-stop.ts"

import type { CheckpointRunner } from "../src/runner.ts"
import type { CheckpointId } from "../src/types.ts"

export interface EditSite {
  readonly page: number
  readonly path: string
  readonly line: number // 1-based line number
  readonly wordStart: number // byte/char index within line
  readonly wordLen: number
  readonly originalWord: string
}

export function splitLines(text: string): string[] {
  return text.split("\n")
}

/**
 * Finds safe same-line plain-prose edit sites across the book by intersecting
 * the lines delivered during each page with plain text lines.
 */
export function findEditSites(
  runner: CheckpointRunner,
  texTexts: ReadonlyMap<string, string>,
  totalPages: number,
  timeline = runner.getTimeline()
): EditSite[] {
  const linesByFile = new Map<string, string[]>()
  for (const [p, t] of texTexts) linesByFile.set(p, splitLines(t))

  // Map each (path, line) to the first page that read it.
  const firstPageOfLine = new Map<string, number>()

  const sites: EditSite[] = []

  for (const entry of timeline) {
    if (entry.kind === "tick") continue
    if (entry.pageNumber < 3 || entry.pageNumber > totalPages - 5) continue

    for (const [path, range] of entry.linesRead) {
      const lines = linesByFile.get(path)
      if (!lines) continue
      for (let l = range.minLine; l <= range.maxLine; l++) {
        const key = `${path}:${l}`
        if (firstPageOfLine.has(key)) continue
        firstPageOfLine.set(key, entry.pageNumber)

        const raw = lines[l - 1]
        if (!raw || raw.length < 30 || raw.length > 3000) continue
        // Only consider prose before the first TeX special or command.
        const prose = raw.split(/[\\$%{}_^~#&[\]<>|]/, 1)[0]!
        // Skip lines that look like bibliography/code/numeric tables.
        if (/^\s*$|^\s*\d/.test(raw)) continue
        // Find a plain lowercase word >= 5 letters surrounded by spaces.
        const m = / ([a-z]{5,12}) /.exec(prose)
        if (!m || m.index === undefined) continue
        sites.push({
          page: entry.pageNumber,
          path,
          line: l,
          wordStart: m.index + 1,
          wordLen: m[1]!.length,
          originalWord: m[1]!,
        })
      }
    }
  }

  return sites.sort((a, b) => a.page - b.page)
}

export function applySameLineReplacement(
  texTexts: Map<string, string>,
  site: EditSite,
  replacement: string
): void {
  const text = texTexts.get(site.path)!
  const lines = splitLines(text)
  const lineText = lines[site.line - 1]!
  lines[site.line - 1] =
    lineText.slice(0, site.wordStart) +
    replacement +
    lineText.slice(site.wordStart + site.wordLen)
  texTexts.set(site.path, lines.join("\n"))
}

export function makeMutatedWord(word: string, tag: number): string {
  // Preserve length or change by 0..2 chars using safe ASCII letters.
  const letters = "bcdfghjklmnpqrstvwxz"
  const c1 = letters[tag % letters.length]!
  const c2 = letters[Math.floor(tag / letters.length) % letters.length]!
  return word.slice(0, 2) + c1 + c2 + word.slice(4)
}

interface EditRunResult {
  readonly stoppedEarly: boolean
  readonly resumedCheckpointId: CheckpointId
  readonly resumedPage: number
  readonly stopPage: number
  readonly pagesRebuilt: number
  readonly index: OnlineStopIndex
  readonly staleHit: boolean
  readonly cancelled?: boolean
}

export function executeEditWithEarlyStop(
  runner: CheckpointRunner,
  index: OnlineStopIndex,
  texTexts: ReadonlyMap<string, string>,
  editPath: string,
  editLine: number,
  getLog: () => string,
  options?: {
    additional?: readonly string[]
    requireDelivery?: EditSite
    retryStale?: boolean
    restart?: CheckpointId
    maxPages?: number
    lastChangedLine?: number
  }
): EditRunResult {
  const newSources = new Map(runner.sources)
  for (const path of [editPath, ...(options?.additional ?? [])]) {
    const text = texTexts.get(path)
    if (text === undefined) newSources.delete(path)
    else
      newSources.set(
        path,
        runner.bindings.source(new TextEncoder().encode(text))
      )
  }

  // Find latest checkpoint strictly before (editPath, editLine).
  const resumeId =
    options?.restart ??
    runner.findCheckpointBefore(editPath, editLine, newSources, true)
  if (resumeId === null) throw new Error("No checkpoint before edit")

  const resumedPage = runner.info(resumeId)!.pageNumber

  runner.restore(resumeId, {
    sources: newSources,
  })

  const session = index.beginRun(resumedPage, newSources, {
    auditedLuaAndCallbacks: true,
  })
  const rebuiltPages: IndexedPage[] = []
  let passedEdit = false

  for (;;) {
    const out = runner.step({
      saveCheckpoints: true,
      saveTicks: false,
      recordOnTimeline: false,
    })

    if (out.stale) {
      const stale = out.stale
      if (options?.retryStale) {
        // Discard the speculative pages and replay from a validated prefix.
        const root = runner["store"].root!
        const safe = runner.info(stale.safeRestartId)
        const restart =
          safe &&
          safe.pageNumber < resumedPage &&
          index.pages[safe.pageNumber - 1]?.checkpointId === safe.id &&
          runner["store"].canMoveSources(safe.id, newSources)
            ? safe.id
            : root
        if (restart === resumeId) throw new Error("No earlier safe checkpoint")
        runner.spliceTimeline(
          index.pages.map((page) => page.checkpointId),
          []
        )
        return executeEditWithEarlyStop(
          runner,
          index,
          texTexts,
          editPath,
          editLine,
          getLog,
          {
            ...options,
            restart,
          }
        )
      }
      return {
        stoppedEarly: false,
        resumedCheckpointId: resumeId,
        resumedPage,
        stopPage: resumedPage + rebuiltPages.length + 1,
        pagesRebuilt: rebuiltPages.length + 1,
        index,
        staleHit: true,
      }
    }

    if (out.pages.length > 0) {
      if (out.pages.length !== 1 || !out.record || !out.checkpoint?.saved) {
        throw new Error("Expected 1 page + record + saved checkpoint")
      }
      const p = out.pages[0]!
      const cpId = out.checkpoint.id!

      const host = runner.inputState(cpId)!
      const openStack = inputStackOf(host)
      passedEdit ||= runner.hasDelivered(
        editPath,
        options?.lastChangedLine ?? editLine
      )
      rebuiltPages.push({
        number: p.number,
        checkpointId: cpId,
        page: p,
        record: out.record,
        openStack,
      })

      const decision = session.observePage(
        p.number,
        p,
        out.record,
        openStack,
        passedEdit &&
          (!options?.requireDelivery ||
            runner.hasDelivered(
              options.requireDelivery.path,
              options.requireDelivery.line
            ))
      )
      if (decision.stop) {
        const prefixPages = [
          ...index.pages.slice(0, resumedPage),
          ...rebuiltPages,
        ]
        const keptSuffixPages = index.pages.slice(p.number)
        const nextIndex = index.splice(prefixPages, p.number, newSources)

        const oldAtStop = index.pages[p.number - 1]!
        runner.spliceTimeline(
          prefixPages.map((pg) => pg.checkpointId),
          keptSuffixPages.map((pg) => pg.checkpointId),
          {
            fromId: cpId,
            ontoId: oldAtStop.checkpointId,
            restartId: cpId,
            restartOrder: p.number,
            differing: decision.differing,
            changedOutputs: decision.changedOutputs,
            keptIds: keptSuffixPages.map((pg) => pg.checkpointId),
          }
        )

        return {
          stoppedEarly: true,
          resumedCheckpointId: resumeId,
          resumedPage,
          stopPage: p.number,
          pagesRebuilt: rebuiltPages.length,
          index: nextIndex,
          staleHit: false,
        }
      }
    }

    // A later keystroke can interrupt an unfinished replay. Retain the
    // previous complete timeline and discard every speculative checkpoint.
    if (
      options?.maxPages &&
      (rebuiltPages.length >= options.maxPages ||
        (out.result.reason === "end" && out.result.status))
    ) {
      runner.spliceTimeline(
        index.pages.map((page) => page.checkpointId),
        []
      )
      return {
        stoppedEarly: false,
        resumedCheckpointId: resumeId,
        resumedPage,
        stopPage: resumedPage + rebuiltPages.length,
        pagesRebuilt: rebuiltPages.length,
        index,
        staleHit: false,
        cancelled: true,
      }
    }

    if (out.result.reason === "end") {
      if (out.result.status) {
        throw new Error(`Edit run exited ${out.result.status}:\n${getLog()}`)
      }
      const prefixPages = [
        ...index.pages.slice(0, resumedPage),
        ...rebuiltPages,
      ]
      const nextIndex = new OnlineStopIndex(
        prefixPages,
        out.result.writes ?? [],
        out.result,
        newSources
      )
      runner.spliceTimeline(
        prefixPages.map((pg) => pg.checkpointId),
        []
      )
      return {
        stoppedEarly: false,
        resumedCheckpointId: resumeId,
        resumedPage,
        stopPage: prefixPages.length,
        pagesRebuilt: rebuiltPages.length,
        index: nextIndex,
        staleHit: false,
      }
    }
  }
}
