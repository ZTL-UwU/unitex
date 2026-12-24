import { describe, expect, test } from "vitest"

import { findPage, type Parts, similarity, textParts } from "./match.ts"

/** Pages whose lines say which section they are. The last is the number. */
const section = (name: string, number: number): Parts[] => [
  new Set([
    ...Array.from({ length: 12 }, (_, i) => `${name} line ${i}`),
    number,
  ]),
]
const document = (names: string[]) => names.map(section)
const find = (names: string[], old: string[], page: number) => {
  const [before, after] = [document(old), document(names)]
  return findPage(page, after.length, after.length - before.length, (i) =>
    similarity(before[page]!, after[i]!)
  )
}

describe("findPage", () => {
  const old = ["a", "b", "c", "d", "e", "f"]

  test("a page that only moved is found", async () => {
    expect(await find(["new", ...old], old, 3)).toBe(4)
    expect(await find(old.slice(2), old, 3)).toBe(1)
    expect(await find(["new", "new too", ...old], old, 5)).toBe(7)
  })

  test("a page that was edited stays where it is", async () => {
    expect(await find(["a", "b", "other", "d", "e", "f"], old, 2)).toBeNull()
    expect(await find(old, old, 2)).toBe(2)
  })

  test("a page that is gone is nowhere", async () => {
    expect(await find(["a", "b", "c"], old, 5)).toBeNull()
  })

  test("without anything to compare, the page count decides", async () => {
    expect(await findPage(3, 7, 1, () => null)).toBe(4)
    expect(await findPage(3, 6, 0, () => null)).toBe(3)
  })

  test("compares few pages, however long the document is", async () => {
    let compared = 0
    await findPage(500, 900, -100, () => {
      compared++
      return 0
    })
    expect(compared).toBeLessThan(20)
  })
})

describe("similarity", () => {
  test("the best kind of parts that both have decides", () => {
    const [none, some, other] = [
      new Set<string>(),
      new Set("ab"),
      new Set("ac"),
    ]
    expect(similarity([some, some], [none, other])).toBe(0.5)
    expect(similarity([some, some], [other, some])).toBe(0.5)
    expect(similarity([none], [some])).toBeNull()
  })
})

test("textParts has the text and not the tags", () => {
  const html = `<div class="a"><span style="x">One</span> <a href="#">two</a></div>`
  expect(textParts(html)).toEqual(new Set(["One", "two"]))
})
