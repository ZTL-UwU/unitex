import { expect, test } from "vitest"
import { article, open } from "../test/clean-session.ts"

test("shipout compares language IDs and the punctuation attribute", async () => {
  // Stand in for the language loader without installing its patterns.
  const script = `
local previous, message = load
load = function(text) message = text return previous(text) end
local function snapshot()
  message = nil
  package.loaded["unitex.states"]()
  assert(message and #message == 66)
  return message
end
local ids = {german=lang.new(21)}
polyglossia = {newloader_loaded_languages=ids}
local first = snapshot()
ids.german = lang.new(22)
assert(snapshot() ~= first)
ids.german = lang.new(21)
assert(snapshot() == first)
luatexbase.attributes.polyglossia_punct = 42
assert(snapshot() ~= first)
load = previous
`
  const bench = open({
    "main.tex": article(String.raw`\directlua{dofile("probe.lua")}Done.`),
    "probe.lua": script,
  })
  await bench.compile()
  expect(bench.viewer.errors).toEqual([])
  expect(bench.viewer.count).toBe(1)
})
