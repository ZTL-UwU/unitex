import type { SvgPage } from "@unitex/compiler-api"
import { describe, expect, test } from "vitest"

import {
  applyPages,
  closeImages,
  emptyList,
  keyOf,
  type PageList,
  type PagesPreview,
} from "./pages.ts"

const page = (page: number, version: number): SvgPage => ({
  page,
  version,
  width: 100,
  height: 200,
  svg: `<svg>${version}</svg>`,
  links: [],
  destinations: [],
})
const preview = (
  pages: SvgPage[],
  rest: Partial<Omit<PagesPreview, "kind" | "pages">> = {}
): PagesPreview => ({
  kind: "svg-pages",
  full: false,
  complete: true,
  incomplete: false,
  pageCount: pages.length,
  pages,
  ...rest,
})
const versions = (list: PageList) => list.pages.map((page) => page?.version)
const apply = (list: PageList, next: PagesPreview) => {
  const result = applyPages(list, next)
  if (!result) throw new Error("It asked for a full preview")
  return result
}
const start = () =>
  apply(
    emptyList,
    preview([page(0, 1), page(1, 2), page(2, 3)], { full: true })
  )

describe("applyPages", () => {
  test("an empty list needs a full preview", () => {
    expect(applyPages(emptyList, preview([page(0, 1)]))).toBeNull()
  })

  test("pages that are not sent again stay", () => {
    const list = apply(start(), preview([page(1, 4)], { pageCount: 3 }))
    expect(versions(list)).toEqual([1, 4, 3])
  })

  test("pages are gone only once the engine got to the end", () => {
    const partly = { pageCount: 1, complete: false }
    const list = apply(start(), preview([page(0, 4)], partly))
    expect(versions(list)).toEqual([4, 2, 3])
    const done = apply(list, preview([], { pageCount: 1 }))
    expect(versions(done)).toEqual([4])
  })

  test("a page that never came needs a full preview", () => {
    expect(applyPages(start(), preview([page(4, 9)], { pageCount: 5 }))).toBe(
      null
    )
    const partly = { pageCount: 5, complete: false }
    const list = apply(start(), preview([page(4, 9)], partly))
    expect(versions(list)).toEqual([1, 2, 3, undefined, 9])
    expect(applyPages(list, preview([], { pageCount: 5 }))).toBeNull()
  })

  test("a full preview forgets the pages, but keeps their room", () => {
    const partly = { full: true, pageCount: 1, complete: false }
    const list = apply(start(), preview([page(0, 1)], partly))
    expect(versions(list)).toEqual([1, undefined, undefined])
    const done = apply(list, preview([page(1, 2)], { pageCount: 2 }))
    expect(versions(done)).toEqual([1, 2])
  })

  test("the same version after a full preview is another drawing", () => {
    const before = start()
    const after = apply(before, preview([page(0, 1)], { full: true }))
    expect(keyOf(after, 0)).not.toBe(keyOf(before, 0))
  })

  test("the latest preview says whether something is missing", () => {
    const list = apply(start(), preview([], { pageCount: 3, incomplete: true }))
    expect(list.incomplete).toBe(true)
    expect(apply(list, preview([], { pageCount: 3 })).incomplete).toBe(false)
  })
})

/** Always the same numbers for the same seed. */
function random(seed: number) {
  return (below: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * below)
  }
}

/**
 * An engine with a document that changes at random. It sends what it must, in
 * one or more parts, and is sometimes stopped between two of them. Then the
 * next compile sends the rest, as the interface asks.
 */
test("random previews always end with the document", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const next = random(seed)
    let list = emptyList
    let version = 0
    let document = Array.from({ length: next(6) }, () => ++version)
    /** What the viewer has been told, by page. */
    let sent: number[] = []
    let isNew = true

    for (let build = 0; build < 25; build++) {
      document = document.flatMap((page) =>
        next(8) === 0 ? [] : next(5) === 0 ? [++version] : [page]
      )
      while (next(3) === 0) document.splice(next(9), 0, ++version)

      let full = isNew || next(12) === 0
      if (full) sent = []
      const changed = document.flatMap((version, i) =>
        sent[i] === version ? [] : [page(i, version)]
      )
      // In any order: the pages in view come first.
      changed.sort(() => next(3) - 1)
      for (;;) {
        const part = changed.splice(0, 1 + next(4))
        const complete = changed.length === 0
        list = apply(list, {
          kind: "svg-pages",
          full,
          complete,
          incomplete: next(2) === 0,
          pageCount: complete ? document.length : next(document.length + 1),
          pages: part,
        })
        full = isNew = false
        for (const { page, version } of part) sent[page] = version
        for (const { page, version } of part) {
          expect(list.pages[page]?.version).toBe(version)
        }
        if (complete) {
          sent.length = document.length
          expect(versions(list)).toEqual(document)
          break
        }
        if (next(6) === 0) break
      }
    }
  }
})

test("closes the bitmaps of a preview that is not used", () => {
  let closed = 0
  const info = page(0, 1)
  const bitmap = { width: 1, height: 1, close: () => closed++ }
  closeImages({
    ...preview([]),
    kind: "bitmap-pages",
    pages: [
      { ...info, image: { page: 0, version: 1, scale: 1, bitmap } },
      { ...info, page: 1, image: null },
    ],
  })
  expect(closed).toBe(1)
})
