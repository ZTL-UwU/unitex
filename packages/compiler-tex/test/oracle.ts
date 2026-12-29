import type { PageEvent } from "../src/types.ts"

export function requirePageList(page: Pick<PageEvent, "bytes" | "number">) {
  if (!page.bytes?.byteLength)
    throw Error("Missing list on page " + page.number)
  return page.bytes
}

export function requirePageOrder(
  pages: readonly { number: number; glyphs?: string }[]
) {
  if (!pages.length) throw Error("Expected at least one page")
  for (const [i, page] of pages.entries()) {
    if (page.number !== i + 1) throw Error("Expected page " + (i + 1))
    // Reject digests from older harness versions that hashed missing lists as empty.
    if (
      "glyphs" in page &&
      (!page.glyphs ||
        page.glyphs ===
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    )
      throw Error("Empty digest on page " + page.number)
  }
}
