import type {
  BitmapPage,
  DrawnPage,
  Preview,
  SvgPage,
} from "@unitex/compiler-api"

export type PagesPreview = Extract<
  Preview,
  { kind: "svg-pages" | "bitmap-pages" | "drawn-pages" }
>

type Page = SvgPage | BitmapPage | DrawnPage

/** What is known of a document that comes page by page. */
export interface PageList {
  /** Undefined for a page that has not been sent yet. */
  readonly pages: readonly (Page | undefined)[]
  readonly complete: boolean
  readonly incomplete: boolean
  /**
   * Goes up with every full preview. Versions may start again then, because the
   * engine may have, so a version alone does not name a drawing.
   */
  readonly round: number
}

export const emptyList: PageList = {
  pages: [],
  complete: false,
  incomplete: false,
  round: 0,
}

/** Returns null if only a full preview can help. */
export function applyPages(
  list: PageList,
  preview: PagesPreview
): PageList | null {
  const { full, complete, incomplete, pageCount } = preview
  if (!full && list.round === 0) return null

  // A full preview that is not complete says nothing yet about the pages after
  // it. Leaving room for them keeps the reader's place until they come.
  const pages: (Page | undefined)[] = full
    ? list.pages.map(() => undefined)
    : list.pages.slice()
  for (const page of preview.pages) pages[page.page] = page
  pages.length = complete ? pageCount : Math.max(pageCount, pages.length)

  // Array.from turns the holes into real entries.
  const known = Array.from(pages)
  // The engine thinks that it has sent everything, so something got lost.
  if (complete && known.includes(undefined)) return null
  return {
    pages: known,
    complete,
    incomplete,
    round: full ? list.round + 1 : list.round,
  }
}

/** Closes the bitmaps of a preview that is not used. */
export function closeImages(preview: Preview): void {
  if (preview.kind !== "bitmap-pages") return
  for (const { image } of preview.pages) image?.bitmap.close()
}

/** Names what a page looks like. Another name, another drawing. */
export function keyOf(list: PageList, page: number): string {
  return `${list.round}.${list.pages[page]!.version}`
}
