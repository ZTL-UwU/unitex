import type { Engine } from "./engine.ts"
import type { SourceVersion } from "./types.ts"

/**
 * Computes the target line to stop AFTER so the checkpoint lies directly
 * before `line` (or before the paragraph containing `line`).
 * Returning `0` means stop before line 1 is read (use the prior checkpoint).
 */
export function targetLine(
  path: string,
  line: number,
  mode: "line" | "paragraph",
  sources: ReadonlyMap<string, SourceVersion>
): number {
  if (line <= 1) return 0
  if (mode === "line") return line - 1

  const src = sources.get(path)
  if (!src) return line - 1
  // Scan backwards from line - 1 to find the blank line starting the paragraph.
  const { bytes, starts } = src
  let l = Math.min(line - 1, starts.length - 1)
  while (l >= 1) {
    const s = starts[l - 1]!
    const e = starts[l]!
    let blank = true
    for (let i = s; i < e; i++) {
      const b = bytes[i]!
      if (b !== 32 && b !== 9 && b !== 10 && b !== 13) {
        blank = false
        break
      }
    }
    if (blank) return l
    l--
  }
  return Math.max(0, line - 1)
}

/** Replay the same input on a short branch. Saving through Engine.step
 * includes the driver state (PDF position, Lua policy, output and file use).
 * As in prepareCursor, save only if the outer command has not overshot. */
export async function prepareParagraph(
  engine: Engine,
  path: string,
  line: number,
  draft: boolean,
  turn: () => Promise<void>,
  interrupted: () => boolean
) {
  const { runner } = engine
  const sources = new Map(runner.sources)
  const file = sources.get(path)
  if (!file || file.byteInput || line > file.starts.length) return
  const target = targetLine(path, line, "paragraph", sources)
  if (!target) return
  const id = runner.findCheckpointBefore(path, target + 1, sources)
  if (id === null || (!draft && engine.isDraft(id))) return
  try {
    engine.restore(id, sources)
    if (runner.hasDelivered(path, target)) return
    engine.begin(2000, interrupted, draft)
    runner.watchParagraph(path, line)
    while (!interrupted()) {
      const out = engine.step(20, {
        save: true,
        savePage: false,
        cursor: { path, line },
      })
      if (out.result.reason === "end" || runner.hasDelivered(path, target))
        return
      await turn()
    }
  } catch {
    // Preparation is optional. The next compile restores the original branch.
  } finally {
    engine.sweep()
    if (!interrupted()) runner.watchParagraph()
  }
}
