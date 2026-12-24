import { expect, test } from "./server.ts"

const svg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`

const chapter = (text: string) =>
  `= Chapter\n${text}\n$ sum_(i=0)^n i^2 $\n#table(columns: 2)[a][b][c][d]\n`

const main = (chapters: number, tail = "") =>
  `#set page(width: 300pt, height: 200pt, numbering: "1 / 1")\n#outline()\n${Array.from(
    { length: chapters },
    (_, i) => `#pagebreak()\n#include "chapter${i}.typ"`
  ).join("\n")}\n${tail}`

/** Each is what changes from the one before. */
const edits: {
  what: string
  files: Record<string, string>
  removed?: string[]
  fails?: boolean
}[] = [
  { what: "a character", files: { "chapter0.typ": chapter("One two.") } },
  { what: "a word", files: { "chapter1.typ": chapter("Three four five.") } },
  {
    what: "a new page, which changes every page number",
    files: { "chapter2.typ": chapter("New."), "main.typ": main(3) },
  },
  { what: "an error", files: { "chapter1.typ": "#nosuch" }, fails: true },
  { what: "another", files: { "chapter0.typ": "#nosuch" }, fails: true },
  {
    what: "both corrected",
    files: {
      "chapter0.typ": chapter("Zero."),
      "chapter1.typ": chapter("*Three.*"),
    },
  },
  {
    what: "an image",
    files: {
      "a.svg": svg("black"),
      "main.typ": main(3, '#image("a.svg")'),
    },
  },
  { what: "another picture in its file", files: { "a.svg": svg("navy") } },
  {
    what: "fewer pages",
    files: { "main.typ": main(1) },
    removed: ["chapter1.typ", "chapter2.typ", "a.svg"],
  },
  {
    what: "a font and a page size",
    files: {
      "main.typ": `#set text(font: "New Computer Modern")\n#set page(fill: aqua)\n${main(1)}`,
    },
  },
  { what: "nothing", files: {} },
  { what: "everything gone", files: { "main.typ": "Only this." } },
  {
    what: "everything back",
    files: {
      "main.typ": main(3),
      "chapter1.typ": chapter("Three four five."),
      "chapter2.typ": chapter("New."),
    },
  },
]

test("previews of changes add up to the same pages as full ones", async ({
  page,
}) => {
  const start = {
    "main.typ": main(2),
    "chapter0.typ": chapter("One."),
    "chapter1.typ": chapter("Three four."),
  }
  const steps = await page.evaluate(
    async ({ start, edits }) => {
      const changes = await typstTest.open(start)
      const full = await typstTest.open(start)
      const steps = []
      for (const { files, removed } of [{ files: {}, removed: [] }, ...edits]) {
        await changes.update(files, removed)
        await full.update(files, removed)
        const [a, b] = await Promise.all([
          changes.compile(),
          full.compile({ fullPreview: true }),
        ])
        steps.push({
          ok: a.last.type === "done" && a.last.ok,
          previews: [a.previews, b.previews].map((list) =>
            list.map(({ full }) => full)
          ),
          pages: await changes.draw(),
          fullPages: await full.draw(),
        })
      }
      return steps
    },
    { start, edits }
  )

  let last = steps[0]!
  expect(last.previews).toEqual([[true], [true]])
  expect(last.pages).toHaveLength(3)
  for (const [i, { what, fails = false }] of edits.entries()) {
    const step = steps[i + 1]!
    expect(step.ok, what).toBe(!fails)
    expect(step.previews, what).toEqual(fails ? [[], []] : [[false], [true]])
    expect(step.pages, what).toEqual(step.fullPages)
    if (fails || what === "nothing") {
      expect(step.pages, what).toEqual(last.pages)
    } else expect(step.pages, what).not.toEqual(last.pages)
    last = step
  }
})

test("a preview after a small edit is small", async ({ page }) => {
  const [first, second] = await page.evaluate(async () => {
    const text = (last: string) =>
      Array.from({ length: 40 }, (_, i) => `= Part ${i}\n#lorem(200)`).join(
        "\n"
      ) + last
    const session = await typstTest.open({ "main.typ": text("") })
    const first = await session.compile()
    await session.update({ "main.typ": text(" End.") })
    return [first.previews[0]!, (await session.compile()).previews[0]!]
  })
  expect(second!.full).toBe(false)
  expect(second!.bytes).toBeLessThan(first!.bytes / 10)
})

test("after a preview that no one read, the next is full", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const session = await typstTest.open({ "main.typ": "One" })
    await session.compile()
    await session.update({ "main.typ": "One\n#pagebreak()\nTwo" })
    await session.compile({ ignore: true })
    await session.update({ "main.typ": "One\n#pagebreak()\nTwo, three" })
    const { previews } = await session.compile()
    const fresh = await typstTest.open({
      "main.typ": "One\n#pagebreak()\nTwo, three",
    })
    await fresh.compile()
    return {
      previews,
      pages: await session.draw(),
      expected: await fresh.draw(),
    }
  })
  expect(result.previews).toMatchObject([{ full: true }])
  expect(result.pages).toHaveLength(2)
  expect(result.pages).toEqual(result.expected)
})

test("a worker that grew too much is replaced without a trace", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const session = await typstTest.open({ "main.typ": "0", "b.typ": "Two" })
    for (let i = 1; i <= 25; i++) {
      await session.update({ "main.typ": `${i}` })
      await session.compile()
    }
    const before = await session.compile()
    await session.update({ "main.typ": "#range(12000000).len()" })
    const large = await session.compile()
    await session.update({ "main.typ": '#include "b.typ"' })
    const after = await session.compile()
    const pdf = await session.exportPdf()
    const fresh = await typstTest.open({ "main.typ": "Two" })
    await fresh.compile()
    return {
      builds: [before, large, after],
      pdf,
      pages: await session.draw(),
      expected: await fresh.draw(),
    }
  })
  const [before, large, after] = result.builds
  expect(large!.last).toMatchObject({ type: "done", ok: true })
  expect(large!.memoryMiB).toBeGreaterThan(before!.memoryMiB + 256)
  expect(large!.previews).toMatchObject([{ full: false }])
  expect(after!.memoryMiB).toBeLessThan(before!.memoryMiB + 10)
  expect(after!.previews).toMatchObject([{ full: true }])
  expect(result.pdf.base64).not.toBe("")
  expect(result.pages).toEqual(result.expected)
})
