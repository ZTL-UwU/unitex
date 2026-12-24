import { createShikiPrimitiveAsync } from "shiki/core"
import { createOnigurumaEngine } from "shiki/engine/oniguruma"
import { expect, test, vi } from "vitest"

import { grammarLoader } from "./grammar-loader.ts"
import { type GrammarEntry, grammars } from "./grammars.ts"

const entry = (name: string, ...embeds: string[]) => ({
  load: vi.fn(() => Promise.resolve({ default: { name } as unknown })),
  embeds,
})
const fails = () => Promise.reject(new Error("offline"))
/** The names in each call of `add`. */
const setUp = (list: Record<string, GrammarEntry>) => {
  const added: string[][] = []
  const load = grammarLoader(list, (grammars) => {
    added.push(grammars.map(({ name }) => name))
    return Promise.resolve()
  })
  return { added, load }
}

test("a language and what it embeds are added together", async () => {
  const { added, load } = setUp({
    a: entry("a", "b", "c"),
    b: entry("b"),
    c: entry("c"),
  })
  await load("a")
  expect(added).toEqual([["a", "b", "c"]])
})

test("each file loads once", async () => {
  const b = entry("b")
  const { load } = setUp({ a: entry("a", "b"), b, c: entry("c", "b") })
  await Promise.all([load("a"), load("c"), load("b")])
  expect(b.load).toHaveBeenCalledTimes(1)
})

test("an embedded language that is missing or fails is left out", async () => {
  const b = entry("b")
  b.load.mockImplementationOnce(fails)
  const { added, load } = setUp({ a: entry("a", "b", "gnuplot"), b })
  await load("a")
  expect(added).toEqual([["a"]])
  await load("b")
  expect(added[1]).toEqual(["b"])
})

test("a language that fails rejects, and works the next time", async () => {
  const a = entry("a", "b")
  a.load.mockImplementationOnce(fails)
  const { added, load } = setUp({ a, b: entry("b") })
  await expect(load("a")).rejects.toThrow("offline")
  expect(added).toEqual([])
  await load("a")
  expect(added).toEqual([["a", "b"]])
})

test("the list only embeds languages that it has", () => {
  for (const [name, { embeds }] of Object.entries(grammars)) {
    for (const other of embeds) expect(grammars, name).toHaveProperty(other)
    expect(embeds, name).not.toContain(name)
  }
  expect(grammars).not.toHaveProperty("gnuplot")
})

test("each grammar loads, under its own name", async () => {
  const highlighter = await createShikiPrimitiveAsync({
    themes: [],
    langs: [],
    engine: createOnigurumaEngine(import("shiki/wasm")),
  })
  const load = grammarLoader(grammars, (list) =>
    highlighter.loadLanguage(...list)
  )
  for (const name of Object.keys(grammars)) {
    await load(name)
    expect(highlighter.getLoadedLanguages()).toContain(name)
  }
})
