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
