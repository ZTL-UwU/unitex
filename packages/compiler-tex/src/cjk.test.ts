import { expect, test } from "vitest"
import { article, open } from "../test/clean-session.ts"
import { LuaFiles } from "./lua/files.ts"
import review from "./lua/cjk.json" with { type: "json" }
import { sha256 } from "./sha256.ts"

test("the pinned stack reports a copied level, global write and replacement", async () => {
  // Stand in for the four writer sites without shipping the TeX package.
  const lines = Array<string>(98).fill("")
  lines[29] = "local charprop_stack_table = {[0]={[7]=1}}"
  lines[43] =
    "local function push(i) charprop_stack_table[i]={[7]=charprop_stack_table[i-1][7]}"
  lines[44] = "end"
  lines[57] = "local function write(i,m,x) charprop_stack_table[i][m]=x"
  lines[58] = "end"
  lines[97] =
    "local function global(i,m,x) for _,row in pairs(charprop_stack_table) do row[m]=x end"
  const bytes = new TextEncoder().encode(lines.join("\n"))
  const root = "/texmf-dist/tex/luatex/luatexja/"
  const files = new Map<string, Uint8Array>()
  const path = root + "ltj-stack.lua"
  const overrides = new LuaFiles(
    files,
    (name) => (name === path ? bytes : null),
    {
      trust: (chunk) => chunk.kind === "file",
    }
  )
  const load = (name: string) =>
    overrides.trust({
      kind: "file",
      name: "@" + root + name,
      bytes,
      binary: false,
      callers: [],
    })
  load("ltj-charrange.lua")
  expect(files.has(path)).toBe(false)
  const original = review.original["ltj-stack.lua"]
  let source: string
  try {
    review.original["ltj-stack.lua"] = sha256(bytes)
    load("ltj-charrange.lua")
    expect(files.has(path)).toBe(true)
    overrides.restore(true)
    expect(files.has(path)).toBe(false)
    load("ltj-charrange.lua")
    source = new TextDecoder().decode(files.get(path))
    load("ltj-stack.lua")
    expect(files.has(path)).toBe(false)
  } finally {
    review.original["ltj-stack.lua"] = original
  }
  const script = `local luatexja = {}
${source}
end
local previous, message = load
load = function(text) message = text return previous(text) end
local function snapshot()
  message = nil
  package.loaded["unitex.states"]()
  assert(message and #message == 66)
  return message
end
snapshot()
push(1)
local copied = snapshot()
write(1,7,2)
assert(snapshot() ~= copied)
write(1,7,nil)
assert(snapshot() ~= copied)
charprop_stack_table[1] = nil
push(1)
assert(snapshot() == copied)
luatexja.isglobal = "global"
global(1,7,3)
local both = snapshot()
charprop_stack_table[1] = nil
push(1)
assert(snapshot() == both)
luatexja.isglobal = nil
write(1,7,1)
assert(snapshot() ~= copied)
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
