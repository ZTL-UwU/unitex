import assert from "node:assert/strict"
import { cacheLua, insert } from "../protocol.mjs"
import { job, page, pause } from "./job.mjs"

const tex = String.raw
const refused = 131072
const include = 262144
const error = 524288
const text = ({ bytes }) => new TextDecoder().decode(bytes)

function finish(j) {
  let end
  do {
    end = j.api.step()
  } while (end.reason !== "end")
  assert.equal(end.status, 0, j.log.join("\n"))
  return end.tail.close.risks
}

// No host, an exception and a non-boolean answer all fail closed.
for (const trustLua of [
  undefined,
  () => {
    throw Error("policy")
  },
  () => 1,
]) {
  const j = job(page, {}, { trustLua })
  j.step("page")
  assert.ok(j.records[0].risks & refused)
  assert.ok(finish(j) & refused)
}

{
  const chunks = []
  const j = job(
    tex`\directlua name {@generator.lua}{
    assert(load("return 1", "@generator.lua"))()
    assert(load("assert(load('return 10'))()", "@generator.lua"))()
    local fn = assert(load("assert(load('return 11'))()", "@generator.lua"))
    assert(load(string.dump(fn)))()
    local function wrapper(v) return load(v) end
    local function generate() assert(wrapper("return 12"))() end
    generate()
    local function tail() return wrapper("return 13") end
    assert(tail())()
    assert(pcall(load, "return 14"))
    assert(loadstring("return 2"))()
    assert(load(string.dump(function() return 3 end)))()
    local i=0
    assert(load(function()
      i=i+1
      if i==1 then return "return " end
      if i==2 then assert(load("return 5"))() return "4" end
    end))()
    assert(not load("return +"))
    require("module")
    dofile("generator.lua")
    assert(loadfile("input.lua"))()
    lua.setbytecode(13, function() return 13 end)
    lua.setbytecode(14, function() return 14 end)
    assert(lua.getbytecode(14)()==14)
  }
  \luabytecode 13
  \shipout\hbox{\latelua{late=9}\vrule width 2pt}`,
    {
      "module.lua": "return 6",
      "generator.lua":
        "local function gen()\n assert(load('return 7'))()\nend\ngen()",
      "input.lua": "return 8",
    },
    {
      trustLua: (c) => {
        chunks.push(c)
        return true
      },
    }
  )
  j.step("page")
  assert.equal(finish(j) & refused, 0)
  const find = (s) => chunks.find((c) => text(c) === s)
  assert.ok(chunks.some((c) => c.kind === "buffer"))
  assert.equal(
    chunks.find((c) => text(c).includes("lua.setbytecode"))?.kind,
    "direct"
  )
  assert.equal(find("return 1").kind, "string")
  assert.equal(find("return 1").callers[0].file, false)
  for (const id of [10, 11]) {
    const [frame] = find("return " + id).callers
    assert.equal(frame.source, "@generator.lua")
    assert.equal(frame.file, false)
  }
  assert.equal(find("return 12").callers.length, 2)
  assert.equal(find("return 13").callers.length, 1)
  assert.ok(find("return 13").callers[0].tail)
  assert.deepEqual(find("return 14").callers, [])
  assert.equal(find("return 2").kind, "string")
  assert.ok(
    chunks.some((c) => c.kind === "string" && c.binary && c.bytes.includes(0))
  )
  assert.equal(find("return 4").kind, "reader")
  assert.equal(find("return 5").kind, "string")
  assert.equal(find("return +").kind, "string")
  assert.equal(find("return 6").kind, "file")
  assert.equal(find("return 8").kind, "file")
  const caller = find("return 7").callers[0]
  assert.match(caller.source, /generator\.lua$/)
  assert.deepEqual([caller.file, caller.line, caller.defined], [true, 2, 1])
  assert.equal(
    chunks.filter((c) => c.kind === "register" && c.binary).length,
    2
  )
  assert.equal(find("late=9").kind, "late")
}

// A virtual font can carry a string command, and a late Lua node can
// contain a registry string instead of a TeX token list.
for (const [kind, setup] of [
  [
    "virtual",
    `local f=font.define{
    name="v", type="virtual", fonts={{id=0}},
    characters={[65]={width=65536,height=65536,commands={{"lua","ran=1"}}}}}
    local g=node.new("glyph") g.font=f g.char=65 tex.box[0].list=g`,
  ],
  [
    "late",
    `local n=node.new("whatsit","late_lua")
    n.data="ran=1" tex.box[0].list=n`,
  ],
]) {
  const j = job(
    tex`\setbox0=\hbox{}\directlua{${setup}}
    \shipout\hbox{\box0\vrule width 2pt}\directlua{assert(ran==1)}`,
    {},
    { trustLua: (c) => c.kind !== kind || text(c) !== "ran=1" }
  )
  j.step("page")
  assert.ok(j.records[0].risks & refused, kind)
  assert.ok(finish(j) & refused)
}

// Refusal follows the heap through replay. A refused chunk still executes.
{
  const j = job(
    tex`\def\value{123}${pause}\directlua{v=\value}${page}\directlua{assert(v==\value)}${page}`,
    {},
    {
      trustLua: (c) => text(c) !== "v=123",
    }
  )
  j.step("explicit")
  const saved = j.api.save(),
    heap = j.m.HEAPU8.slice()
  j.step("page")
  j.step("page")
  for (const record of j.records) assert.ok(record.risks & refused)
  j.m.HEAPU8.set(heap)
  j.api.restore(saved)
  insert(j.m, tex`\def\value{456}\relax`)
  j.step("page")
  assert.equal(j.records.at(-1).risks & refused, 0)
  assert.equal(finish(j) & refused, 0)
}

// The last Lua finalizer runs after the closing keys have been recorded.
{
  const j = job(
    tex`\directlua{keep=setmetatable({}, {__gc=function() load("return 99") end})}${page}`,
    {},
    {
      trustLua: (c) => text(c) !== "return 99",
    }
  )
  j.step("page")
  assert.equal(j.records[0].risks & refused, 0)
  assert.ok(finish(j) & refused)
}

{
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOoBgAAfQB8EB20bAAAAABJRU5ErkJggg==",
    "base64"
  )
  const j = job(
    tex`\saveimageresource{a.png}\directlua{pdf.includeimage(1)}${page}`,
    { "a.png": pixel }
  )
  j.step("page")
  assert.ok(j.records[0].risks & include)
  assert.ok(finish(j) & include)
}

// A finalizer runs on top of whatever Lua was doing. That is not its caller.
{
  const chunks = []
  const j = job(
    tex`\directlua{dofile("wrap.lua")(dofile("gen.lua"))}${page}`,
    {
      "wrap.lua": `local function wrapper(v) return load(v) end
        return function(work)
          setmetatable({}, {__gc=function() wrapper("return 21") end})
          work()
        end`,
      "gen.lua": `return function()
        wrapped = function() load("return 22") end
        setmetatable({}, {__gc=wrapped})
        local t={} for i=1,200000 do t[i]={i} end
      end`,
    },
    {
      trustLua: (c) => {
        chunks.push(c)
        return true
      },
    }
  )
  j.step("page")
  finish(j)
  const callers = (s) => chunks.find((c) => text(c) === s).callers
  // Both frames of the first are its own. The second has only one.
  assert.deepEqual(
    callers("return 21").map((f) => [f.source.slice(-8), f.line]),
    [
      ["wrap.lua", 1],
      ["wrap.lua", 3],
    ]
  )
  assert.deepEqual(
    callers("return 22").map((f) => [f.source.slice(-7), f.line]),
    [["gen.lua", 2]]
  )
}

// Lua from the terminal is not a file.
{
  const kinds = []
  const j = job(
    tex`\directlua{loadfile()}${page}`,
    {},
    {
      trustLua: (c) => {
        if (c.name === "=stdin") kinds.push(c.kind)
        return c.kind !== "other"
      },
    }
  )
  j.step("page")
  assert.deepEqual(kinds, ["other"])
  assert.ok(finish(j) & refused)
}

// Errors: how many, and what TeX itself remembers until a paragraph ends.
{
  const run = (body) => {
    const j = job(body)
    let end = j.api.step(["--ini", "--interaction=nonstopmode", "main.tex"])
    while (end.reason !== "end") end = j.api.step()
    process.exitCode = 0
    return { pages: j.records, end }
  }
  const wrong = tex`\errmessage{Wrong}`
  const paragraph = tex`\setbox0\vbox{\noindent\vrule\par}`
  const plain = run(page + page)
  const once = run(wrong + page + wrong + page + wrong)
  const over = run(wrong + paragraph + page + page)
  const batch = run(tex`\batchmode ` + page + page)
  assert.deepEqual(
    plain.pages.map((r) => [r.errors, r.risks & error]),
    [
      [0, 0],
      [0, 0],
    ]
  )
  assert.deepEqual(
    once.pages.map((r) => [r.errors, r.risks & error]),
    [
      [1, error],
      [2, error],
    ]
  )
  assert.equal(once.end.tail.close.errors, 3)
  assert.equal(once.end.status, 1)
  // The same text follows, so only TeX's own count differs.
  const first = run(wrong + page + page)
  assert.notDeepEqual(first.pages[0].boundary, plain.pages[0].boundary)
  assert.notDeepEqual(batch.pages[0].boundary, plain.pages[0].boundary)
  assert.equal(over.pages[0].errors, 1)
  const calm = run(paragraph + page + page)
  assert.deepEqual(over.pages[0].boundary, calm.pages[0].boundary)
  const many = run(wrong.repeat(100) + page)
  assert.equal(many.pages.length, 0)
  assert.equal(many.end.tail.close, undefined)
}

{
  let calls = 0
  const trust = cacheLua(() => ++calls === 1)
  const a = { kind: "direct", name: "x", bytes: Uint8Array.of(255, 0) }
  assert.ok(trust(a))
  assert.ok(trust(structuredClone(a)))
  assert.equal(calls, 1)
  assert.ok(!trust({ ...a, kind: "late" }))
  assert.ok(!trust({ ...a, name: "y" }))
  assert.ok(!trust({ ...a, bytes: Uint8Array.of(254, 0) }))
}
console.log("Lua loads and checkpointed refusal OK")
