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

function tableChunk(text: string, database = false) {
  const frame = (file: string, line: number, defined: number) => ({
    source: "@/texmf-dist/tex/luatex/" + file,
    line,
    defined,
    file: true,
    tail: false,
  })
  const loader = "luaotfload/fontloader-basics-gen.lua"
  return {
    ...chunk(text, "string"),
    callers: database
      ? [
          frame("lualibs/lualibs-basic-merged.lua", 30, 28),
          frame("luaotfload/luaotfload-database.lua", 3550, 3515),
        ]
      : [frame(loader, 361, 353), frame(loader, 344, 336)],
  }
}

it("digests constant font tables apart from the top-level clock", () => {
  const digest = (clock: number, feature: number) => {
    const policy = new LuaPolicy("main.tex")
    const table = tableChunk(
      `return {["name"]="Fira Sans",settings={-1.25e-3,true,false,nil,["time"]=${feature}},["time"]=${clock},\n}\n`
    )
    expect(policy.trust(table)).toBe(true)
    return policy.state.digest
  }
  expect(digest(1, 3)).toBe(digest(2, 3))
  expect(digest(1, 3)).not.toBe(digest(1, 4))
  const names = tableChunk(
    'return { ["name:Example"]={ "Example.otf", false } }',
    true
  )
  expect(new LuaPolicy("a").trust(names)).toBe(true)
  expect(new LuaPolicy("a").trust({ ...names, callers: [] })).toBe(false)
})

it("rejects programs hidden in generated font data", () => {
  for (const text of ["return {}", 'return {["name"]="A"}'])
    expect(new LuaPolicy("a").trust(chunk(text))).toBe(false)
  for (const text of [
    "return {} f()",
    "return {} -- extra",
    "return {--x\n}",
    "return {--1}",
    "return {1--2\n}",
    "return {x=y}",
    "return {[f()]=1}",
    "return {a=2*3}",
    "return {a=0+1}",
    "return {[[x]]}",
    'return {"x"..""}',
    'return {"x\\"..f()}',
    "return {x={y=function() end}}",
    "return {1}, {}",
    "return {a=...",
    'return {["time"]=f()}',
    'return {["time"]=1,["time"]=2}',
    "return " + "{".repeat(500) + "}".repeat(500),
  ]) {
    for (const database of [false, true])
      expect(new LuaPolicy("a").trust(tableChunk(text, database)), text).toBe(
        false
      )
  }
})

it("accepts constant LuaTeX-ja caches only from the reviewed writer", () => {
  const sample = tableChunk('return {a=0x1.9cac083126e98p-1,b="a\\\nb"}', true)
  const writer = {
    source: "@/texmf-dist/tex/luatex/luatexja/ltj-base.lua",
    line: 278,
    defined: 274,
    file: true,
    tail: false,
  }
  const callers = [sample.callers[0]!, writer]
  const trust = (text: string) =>
    new LuaPolicy("main.tex").trust({ ...chunk(text, "string"), callers })
  expect(new LuaPolicy("main.tex").trust({ ...sample, callers })).toBe(true)
  expect(trust("return {0x0p+0}")).toBe(true)
  for (const value of ["0x1p-1+1", "0x1p2..f()", '"a\\\n"..f()', "0x1p-"])
    expect(trust(`return {${value}}`)).toBe(false)
  for (const change of [{ file: false }, { line: 311 }, { defined: 1 }])
    expect(
      new LuaPolicy("main.tex").trust({
        ...sample,
        callers: [callers[0]!, { ...writer, ...change }],
      })
    ).toBe(false)
})

it("leaves family lookups and math font writes to the table observers", () => {
  const font = "luatexja.stack.set_stack_font(luatexja.stack_table_index."
  const lookup = "luatexja.jfont.search_kfam()"
  const digest = (code: string) => {
    const policy = new LuaPolicy("main.tex")
    return policy.trust(chunk(code)) && policy.state.digest
  }
  expect(digest(lookup)).toBe("")
  for (const size of ["MJT", "MJS", "MJSS"]) {
    const set = font + size + ", (4), "
    expect(digest(set + "32)")).toBe("")
    expect(digest(set + "33)")).toBe("")
    for (const arg of ["f()", "1+2", "123456", "4) f("])
      expect(digest(set + arg + ")")).toBe(false)
  }
  expect(digest(font + "MJT, (f()), 32)")).toBe(false)
  expect(digest(lookup + " f()")).toBe(false)
})

it("keeps setup and callbacks ordered while TeX and observed tables cover repeated commands", () => {
  const policy = new LuaPolicy("main.tex")
  for (const code of [
    "luatexja.direction.lastbox_hook()",
    "luatexja.direction.set_list_direction(4, 'yoko')",
    "luatexja.direction.set_list_direction(3, 'tate')",
    "luatexja.ext_get_parameter_binary('chartorange', (27880))",
    "luatexja.stack.set_stack_font(luatexja.stack_table_index.MJT, (10), 54)",
    "tex.globaldefs=0",
  ]) {
    expect(policy.trust(chunk(code))).toBe(true)
    expect(policy.state.digest).toBe("")
    expect(new LuaPolicy("main.tex").trust(chunk(code + " f()"))).toBe(false)
  }
  for (const code of [
    'fontspec.check_ot_script("l_fontspec_font","hani")',
    "pgfplots.LOAD_TIME_CATCODETABLE = 20",
    "pgfplots.LOAD_TIME_CATCODETABLE = 17",
    "luatexja.listings.insert_cb()",
    "luatexja.listings.insert_cb()",
    "luatexja.listings.remove_cb()",
    "luatexja.charrange.add_char_range(128,879, 1)",
  ]) {
    const before = policy.state.digest
    expect(policy.trust(chunk(code))).toBe(true)
    expect(policy.state.digest).not.toBe(before)
    expect(new LuaPolicy("main.tex").trust(chunk(code + " f()"))).toBe(false)
  }
  for (const code of [
    "luatexja.direction.lastbox_hook(1)",
    "tex.globaldefs=1",
    "luatexja.stack.set_stack_font(luatexja.stack_table_index.MJT, (1+1), 54)",
    "pgfplots.LOAD_TIME_CATCODETABLE = f()",
    "luatexja.ext_get_parameter_binary('unknown', (4))",
    "luatexja.ext_get_parameter_binary('jacharrange', (f()))",
  ])
    expect(new LuaPolicy("main.tex").trust(chunk(code))).toBe(false)
})

it("restores the last parameter scope independently of the ordered loads", () => {
  const policy = new LuaPolicy("main.tex")
  const global = chunk("luatexja.isglobal='global'")
  const local = chunk("luatexja.isglobal=''")
  policy.state = { digest: "", tables: "a".repeat(64) }
  const initial = policy.boundary
  expect(policy.trust(local)).toBe(true)
  const saved = policy.state
  const here = policy.boundary
  expect(here).not.toBe(initial)
  expect(policy.trust(global)).toBe(true)
  const there = policy.boundary
  expect(there).not.toBe(here)
  expect(policy.trust(local)).toBe(true)
  expect(policy.boundary).toBe(here)
  expect(policy.trust(global)).toBe(true)
  expect(policy.boundary).toBe(there)
  policy.state = saved
  expect(policy.boundary).toBe(here)
  expect(policy.trust({ ...local, binary: true })).toBe(false)
})

it("keeps font queries out of the history but records ligature changes", () => {
  const policy = new LuaPolicy("main.tex")
  for (const code of [
    "microtype.if_str_eq([[TU/LatinModernRoman///]],[[////]])",
    "microtype.if_int([[/backslash]])",
    "microtype.if_dimen([[10.95]])",
    "microtype.add_ls([[50]],[[]])",
    'fontspec.check_ot_script("TU/latinmodern-math.otf(0)/m/n/10","math")',
  ]) {
    expect(policy.trust(chunk(code))).toBe(true)
    expect(policy.state.digest).toBe("")
    expect(new LuaPolicy("main.tex").trust(chunk(code + " f()"))).toBe(false)
  }
  const write = chunk("microtype.noligatures([[TU/lmr/m/n/10/50ls ]],[[102]])")
  expect(policy.trust(write)).toBe(true)
  const first = policy.state.digest
  expect(first).not.toBe("")
  expect(policy.trust(write)).toBe(true)
  expect(policy.state.digest).not.toBe(first)
  for (const code of [
    "microtype.if_int([[1]]); f() --]])",
    "microtype.if_str_eq([[x]],f() or [[y]])",
    "microtype.add_ls([[50]],[[x]])",
    'fontspec.check_ot_script("TU/a"..f().."(0)/m/n/10","math")',
  ])
    expect(new LuaPolicy("main.tex").trust(chunk(code))).toBe(false)
})

it("invalidates a published language map on a cached loader call", () => {
  const policy = new LuaPolicy("main.tex")
  const load = chunk(
    "token.set_char('l@german',polyglossia.newloader'german','global')"
  )
  const before = { digest: "", tables: "a".repeat(64) }
  for (let i = 0; i < 2; i++) {
    policy.state = before
    expect(policy.trust(load)).toBe(true)
    expect(policy.boundary).toBeUndefined()
  }
})

it("checks matching locale slots, language names and font operands", () => {
  const setup =
    " Babel.locale_props[5] = {} Babel.locale_props[5].name = 'dutch' Babel.locale_props[5].vars = {} "
  const load = "token.set_char('l@czech',polyglossia.newloader'czech','global')"
  const script = "Babel.locale_props[5].script = 'Latn'"
  const probe =
    'fontspec.check_ot_lang("TU/LibertinusSerif-Regular.otf(1)/m/n/7","UKR","cyrl")'
  const policy = new LuaPolicy("main.tex")
  for (const code of [setup, load, script]) {
    const before = policy.state.digest
    expect(policy.trust(chunk(code))).toBe(true)
    expect(policy.state.digest).not.toBe(before)
  }
  const before = policy.state.digest
  expect(policy.trust(chunk(probe))).toBe(true)
  expect(
    policy.trust(
      chunk('fontspec.check_ot_feat("l_fontspec_font","smcp","dflt","cyrl")')
    )
  ).toBe(true)
  expect(policy.state.digest).toBe(before)
  for (const code of [
    setup.replace("[5]", "[6]"),
    setup.replace("dutch", "Arabic"),
    setup.replace("dutch", "HEBREW"),
    load.replaceAll("czech", "ArAbIc"),
    setup.replace("dutch", "a' f() --"),
    load.replace("czech", "italian"),
    load.replaceAll("czech", "hebrew"),
    script.replace("Latn", "Arab"),
    probe.replace("UKR", 'A"..f().."B'),
    probe.replace("_lang", "_feat"),
    probe + " f()",
  ])
    expect(new LuaPolicy("main.tex").trust(chunk(code))).toBe(false)
})
