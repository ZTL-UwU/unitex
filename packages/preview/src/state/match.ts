/**
 * Finds the page that the reader sees in the next state of the document. Pages
 * have no lasting name: if one is added in front, every number changes, and
 * with printed page numbers every page does too. So this compares contents.
 */

/** What a page consists of, such as its lines of text. */
export type Parts = ReadonlySet<string | number>

/**
 * From 0 to 1. Each look can have several kinds of parts, the best kind first.
 * The first kind that both have decides. Null if there is none.
 */
export function similarity(
  a: readonly Parts[],
  b: readonly Parts[]
): number | null {
  for (const [i, ours] of a.entries()) {
    const theirs = b[i]
    if (!theirs || ours.size === 0 || theirs.size === 0) continue
    let common = 0
    for (const part of ours) if (theirs.has(part)) common++
    return common / Math.max(ours.size, theirs.size)
  }
  return null
}

/** The pieces of text between the tags. */
export function textParts(html: string): Parts {
  return new Set(html.split(/<[^>]*>/).filter((text) => text.trim() !== ""))
}

const sameEnough = 0.9
const similarEnough = 0.5
const maxDistance = 6

/**
 * Where the page is now that was at `page` before. Null if it is nowhere near.
 *
 * `grownBy` is how many pages the document has gained. `compare` tells how
 * similar the page at a new place is to the one before.
 */
export async function findPage(
  page: number,
  count: number,
  grownBy: number,
  compare: (page: number) => number | null | Promise<number | null>
): Promise<number | null> {
  const here = page < count ? await compare(page) : 0
  if (here === 1 || (here !== null && here >= sameEnough && grownBy === 0)) {
    return page
  }

  const reach = Math.min(maxDistance, Math.abs(grownBy) + 2)
  const near = Array.from({ length: reach }, (_, i) => [
    page + i + 1,
    page - i - 1,
  ]).flat()
  let best = page
  let bestScore = here ?? 0
  for (const candidate of new Set([page + grownBy, ...near])) {
    if (candidate === page || candidate < 0 || candidate >= count) continue
    const score = await compare(candidate)
    if (score === null) {
      // Nothing to compare. The page was sent again and the count has changed,
      // so the change was most likely in front of it.
      if (here === null && candidate === page + grownBy) return candidate
      continue
    }
    if (score > bestScore) [best, bestScore] = [candidate, score]
    if (score === 1) break
  }
  if (bestScore >= similarEnough) return best
  return here === null ? page : null
}
