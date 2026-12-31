import { expect, it } from "vitest"
import { LuaPolicy } from "../src/lua/policy.ts"

const chunk = (code: string, kind = "direct") => ({
  kind,
  name: "@/texmf-dist/tex/latex/base/ltluatex.lua",
  bytes: new TextEncoder().encode(code),
  binary: false,
  callers: [],
})

it("remembers a refusal until restoring the checkpoint before it", () => {
  const policy = new LuaPolicy("main.tex")
  const wait = chunk("tex.host_wait()")
  const start = policy.state
  expect(policy.trust(wait)).toBe(true)
  const first = policy.state
  expect(first.digest).not.toBe(start.digest)
  expect(policy.trust(chunk("x=1", "file"))).toBe(false)
  expect(policy.state.refused).toEqual({
    kind: "file",
    name: wait.name,
    text: "x=1",
  })
  expect(policy.trust(wait)).toBe(false)
  policy.state = start
  expect(policy.trust(wait)).toBe(true)
  expect(policy.state).toEqual(first)
  expect(policy.trust({ ...wait, kind: "late" })).toBe(false)
})

it("accepts quoted operands, without admitting Lua expressions or extra statements", () => {
  const prefix = "oberdiek.pdftexcmds.strcmp"
  for (const args of ['("abc","def")', String.raw`("a\"b","c\\")`]) {
    const policy = new LuaPolicy("main.tex")
    expect(policy.trust(chunk(prefix + args))).toBe(true)
    expect(policy.state.digest).toBe("")
  }
  for (const args of [
    '(x,"def")',
    '("a", "b")',
    '("x","y") f()',
    '("x","y"..z)',
    '("a","\\")',
  ]) {
    expect(new LuaPolicy("main.tex").trust(chunk(prefix + args))).toBe(false)
  }
})

it("checks the job path and the provenance of generated code", () => {
  const main = chunk("tex.sprint(-2,string.char(97))")
  expect(new LuaPolicy("a").trust(main)).toBe(true)
  expect(new LuaPolicy("b").trust(main)).toBe(false)
  expect(new LuaPolicy("a").trust({ ...main, kind: "string" })).toBe(false)
  expect(new LuaPolicy("a").trust(chunk("return 1", "virtual"))).toBe(false)
})

it("pins the reviewed bibliography queries including their operand", () => {
  for (const name of ["filesize", "filemdfivesum"]) {
    const query = (file: string) =>
      chunk(`oberdiek.pdftexcmds.${name}("${file}")`)
    const policy = new LuaPolicy("hott-flat.tex")
    expect(policy.trust(query("hott-flat.brf"))).toBe(true)
    expect(policy.state.digest).not.toBe("")
    expect(policy.trust(query("hott-flat.log"))).toBe(false)
  }
})

it("limits modification dates to the two image paths the package probes", () => {
  const probe = (file: string) =>
    new LuaPolicy("main.tex").trust(
      chunk(`oberdiek.pdftexcmds.filemoddate("${file}")`)
    )
  expect(probe("plot.svg")).toBe(true)
  expect(probe("images/plot.pdf")).toBe(true)
  for (const file of [
    "main.log",
    "main.pdf",
    "../plot.svg",
    "/plot.svg",
    "images/../main.pdf",
  ])
    expect(probe(file)).toBe(false)
})

it("accepts a table digest only from the pinned observer and invalidates it on a later write", () => {
  const frame = (source: string, line: number, defined: number) => ({
    source,
    line,
    defined,
    file: true,
    tail: false,
  })
  const callers = [
    frame("@/texmf-dist/tex/luatex/lualibs/lualibs-basic-merged.lua", 30, 28),
    frame("@/unitex/states.lua", 10, 9),
  ]
  const tables = "ab".repeat(32)
  const report = { ...chunk("--" + tables, "string"), callers }
  const policy = new LuaPolicy("main.tex")
  expect(policy.trust(report)).toBe(true)
  const checkpoint = policy.state
  expect(checkpoint.tables).toBe(tables)
  expect(policy.trust({ ...chunk("--dirty", "string"), callers })).toBe(true)
  expect(policy.state.tables).toBeUndefined()
  policy.state = checkpoint
  expect(policy.state.tables).toBe(tables)
  expect(
    policy.trust({
      ...report,
      callers: callers.map((f) => ({ ...f, file: false })),
    })
  ).toBe(false)
  expect(
    new LuaPolicy("main.tex").trust({
      ...chunk("--" + tables + "\nx=1", "string"),
      callers,
    })
  ).toBe(false)
})
