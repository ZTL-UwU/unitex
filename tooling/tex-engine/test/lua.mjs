import assert from "node:assert/strict"
import { cacheLua } from "../protocol.mjs"
import { job, page, pause } from "./job.mjs"

const tex = String.raw
const refused = 131072
const include = 262144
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
    assert((loadstring or load)("return 2"))()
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
  assert.equal(find("return 1").caller.file, false)
  assert.equal(find("return 2").kind, "string")
  assert.ok(
    chunks.some((c) => c.kind === "string" && c.binary && c.bytes.includes(0))
  )
  assert.equal(find("return 4").kind, "reader")
  assert.equal(find("return 5").kind, "string")
  assert.equal(find("return +").kind, "string")
  assert.equal(find("return 6").kind, "file")
  assert.equal(find("return 8").kind, "file")
  const caller = find("return 7").caller
  assert.match(caller.source, /generator\.lua$/)
  assert.deepEqual([caller.file, caller.line, caller.defined], [true, 2, 1])
  assert.equal(
    chunks.filter((c) => c.kind === "register" && c.binary).length,
    2
  )
  assert.equal(find("late=9").kind, "late")
}

// Refusal follows the heap through replay. A refused chunk still executes.
{
  let allow = false
  const j = job(
    tex`${pause}\directlua{v=123}${page}\directlua{assert(v==123)}${page}`,
    {},
    {
      trustLua: (c) => allow || text(c) !== "v=123",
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
  allow = true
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
