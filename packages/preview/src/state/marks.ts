import type { PageBox, PageLocation } from "@unitex/compiler-api"
import type { CursorColor } from "@unitex/ui/lib/cursor-colors"

/** Marks what changed on the pages. */
export interface PageMark {
  /** Marks with the same one belong together. */
  id: string
  kind: "added" | "removed" | "moved"
  boxes: readonly PageBox[]
  /** Lines in the margin. `x` is where the text beside them begins. */
  bars: readonly Omit<PageBox, "width">[]
  /** Who did it, for the margin. At most two are shown. */
  people: readonly { initials: string; color: CursorColor }[]
}

/** The mark at a place, or the innermost of several. */
export function markAt(
  marks: readonly PageMark[],
  { page, x, y }: PageLocation
): string | null {
  // A finger or a mouse does not hit a line of text exactly.
  const slack = 2
  let best: string | null = null
  let least = Infinity
  for (const { id, boxes, bars } of marks) {
    for (const box of boxes) {
      const isIn =
        box.page === page &&
        x >= box.x - slack &&
        x <= box.x + box.width + slack &&
        y >= box.y - slack &&
        y <= box.y + box.height + slack
      const size = box.width * box.height
      if (isIn && size < least) [best, least] = [id, size]
    }
    const isBeside = bars.some(
      (bar) =>
        bar.page === page &&
        x >= bar.x - barSpace &&
        x < bar.x &&
        y >= bar.y &&
        y <= bar.y + bar.height
    )
    if (isBeside) best ??= id
  }
  return best
}

/** What the lines in the margin and the initials take, in points. */
export const barSpace = 26
