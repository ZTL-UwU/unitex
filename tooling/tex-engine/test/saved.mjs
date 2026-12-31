// User-defined whatsits, hyphenation and link actions over two runs that differ
// before their first page only. A later page reads what was saved. Until then
// each record has to say that the runs differ, and afterwards that they agree.
//
//     node saved.mjs OUT
import assert from "node:assert/strict"
import { differences } from "./reuse.mjs"
import { runJob, trace } from "./trace.mjs"

const tex = String.raw
const start = tex`\catcode35=6 \catcode37=12 \catcode0=12 \def\ship#1{\shipout\hbox{\vrule width 9pt height 9pt#1}}
\def\show#1{\ship{\pdfextension startlink user{/Subtype/Link/A<</S/URI/URI(\directlua{tex.sprint(-2, #1)})>>}\vrule width 9pt\pdfextension endlink}}
\def\user#1{\directlua{node.write(user{#1})}}
\directlua{
  local nodes = node
  function rule(width) local n = nodes.new("rule") n.width = width return n end
  function number(id, value)
    local n = nodes.new("whatsit", "user_defined")
    n.user_id = id n.type = 100 n.value = value
    return n
  end
  function list(...)
    local head
    for i = select("\string#", ...), 1, -1 do
      local n = select(i, ...)
      if head then n.next = head head.prev = n end
      head = n
    end
    return head
  end
  function attributes(...)
    local n = nodes.new("glue")
    for i = 1, select("\string#", ...), 2 do
      nodes.set_attribute(n, (select(i, ...)), (select(i + 1, ...)))
    end
    return n.attr
  end
  function levels(count, value)
    for i = 1, count do value = user{1, 110, value} end
    return value
  end
  function boxes(count, value)
    for i = 1, count do value = (nodes.hpack(value)) end
    return value
  end
  function user(t)
    local n = nodes.new("whatsit", "user_defined")
    n.user_id = t[1] n.type = t[2]
    if t[3] then n.value = t[3] end
    return n
  end
  function text(head)
    local result = {}
    local n = head
    while n do
      local id = nodes.type(n.id)
      if id == "hlist" or id == "vlist" then
        table.insert(result, "[" .. n.width .. text(n.list) .. "]")
      elseif id == "ins" then
        table.insert(result, "[" .. text(n.list) .. "]")
      elseif id == "rule" then
        table.insert(result, "r" .. n.width)
      elseif id == "whatsit" and n.subtype == nodes.subtype("user_defined") then
        local v = n.value
        if n.type == 97 then
          local a = v and v.next v = ""
          while a do v = v .. a.number .. "=" .. a.value .. "+" a = a.next end
        elseif n.type == 110 then v = v and text(v) or "none"
        elseif n.type == 116 then v = \string#v .. "+" .. v[\string#v][2]
        end
        table.insert(result, "u" .. n.user_id .. "," .. n.type .. "," .. tostring(v))
      end
      n = n.next
    end
    return table.concat(result, ";")
  end
  letters_font = font.define({ name = "letters", size = 655360, designsize = 655360,
    parameters = {}, characters = (function()
      local all = { [45] = { width = 9, height = 9, depth = 0 } }
      for i = 97, 122 do all[i] = { width = 9, height = 9, depth = 0 } end
      return all
    end)() })
  function breaks(word, language)
    local letters = {}
    for i = 1, \string#word do
      local g = nodes.new("glyph")
      g.font = letters_font g.char = word:byte(i) g.lang = language or 0 g.subtype = 1
      g.left = 1 g.right = 1 g.uchyph = 1
      letters[i] = g
    end
    local head, result = list(nodes.new("glue"), table.unpack(letters)), ""
    lang.hyphenate(head)
    for n in nodes.traverse(head.next) do
      result = result .. (n.id == nodes.id("disc") and "-" or string.char(n.char))
    end
    return result
  end
}
`
const names = (page) =>
  JSON.stringify([page.destinations, page.links, page.unfollowed])

/** The pages of both runs, and after which of them the old ones may stay. */
function compare(a, b) {
  const [old, next] = [a, b].map((body) => runJob(start + body))
  assert.equal(old.pages.length, next.pages.length)
  for (const { records, pages } of [old, next]) {
    for (const { risks } of records) assert.equal(risks & ~3, 0, a)
    for (const { unsupported } of pages) assert.deepEqual(unsupported, [], a)
  }
  const { blockers } = differences(trace(old), trace(next))
  return {
    blockers: blockers.map((blocker) => !!blocker),
    differing: old.pages.map((page, i) => names(page) !== names(next.pages[i])),
  }
}

let cases = 0
/**
 * `make(a)` and `make(b)` come before three pages that are the same in both runs.
 * The next one follows `read`, and the last one `clear`.
 */
function seen(make, a, b, read, { clear = "", before = [] } = {}) {
  const body = (value) =>
    [...before, make(value) + tex`\ship{}`, "", "", read, clear + tex`\ship{}`]
      .map((page) => page || tex`\ship{}`)
      .join("")
  const { blockers, differing } = compare(body(a), body(b))
  const name = `${make(a)} and ${make(b)}`
  const at = before.length
  const part = (list, from, to) => list.slice(at + from, at + to)
  assert.deepEqual(
    part(differing, 0, 5),
    [false, false, false, true, false],
    name
  )
  assert.deepEqual(part(blockers, 0, 3), [true, true, true], name)
  if (clear) assert.deepEqual(part(blockers, 3, 5), [false, false], name)
  // The same twice is the same.
  assert.ok(!compare(body(a), body(a)).blockers.includes(true), name)
  cases++
}
/** Two ways to the same state. */
function equal(a, b) {
  const { blockers } = compare(
    ...[a, b].map((body) => tex`${body}\ship{}\ship{}`)
  )
  assert.deepEqual(blockers, [false, false], `${a} and ${b}`)
  cases++
}

// User-defined whatsits: what they have in them.
const nested = (inner) => tex`7, 110, list(rule(5), ${inner})`
const values = [
  ["7, 100, 1", "8, 100, 1"],
  ["7, 100, 1", "7, 100, 2"],
  ["7, 110", "7, 100"],
  ["7, 110", "7, 110, rule(5)"],
  ["7, 110, rule(5)", "7, 110, rule(6)"],
  ["7, 110, list(rule(5), rule(5))", "7, 110, rule(5)"],
  [nested("number(1, 1)"), nested("number(1, 2)")],
  [nested("user{1, 110, rule(3)}"), nested("user{1, 110, rule(4)}")],
  [
    nested("(node.hpack(list(rule(1), number(2, 3))))"),
    nested("(node.hpack(list(rule(1), number(3, 3))))"),
  ],
  ["7, 115, 'ab'", "7, 115, 'ac'"],
  ["7, 115, 'a'", "7, 115, 'b'"],
  ["7, 116, 'ab'", "7, 116, 'ac'"],
  ["7, 97, attributes(1, 2)", "7, 97, attributes(1, 3)"],
  ["7, 97, attributes(1, 2)", "7, 97, attributes(2, 2)"],
  ["7, 97", "7, 97, attributes(1, 2)"],
  // As deep as a list may be.
  ["7, 110, levels(63, rule(1))", "7, 110, levels(63, rule(2))"],
  ["7, 110, boxes(500, rule(1))", "7, 110, boxes(500, rule(2))"],
]
const box = tex`\show{text(tex.box[1])}`
const clear = { clear: tex`\setbox1=\box2 ` }
for (const [a, b] of values)
  seen((v) => tex`\setbox1=\hbox{\user{${v}}}`, a, b, box, clear)
// LuaTeX takes other types for numbers, but can't free one.
seen((v) => tex`\setbox1=\hbox{\user{${v}}}`, "7, 100, 1", "7, 120, 1", box)
seen((v) => tex`\setbox1=\hbox{\user{${v}}}`, "7, 120, 1", "7, 120, 2", box)

// Where they can wait for a later page.
const lists = tex`\show{text(tex.lists.contrib_head) .. text(tex.lists.page_head)}`
const places = [
  [(v) => tex`\setbox1=\vbox{\hbox{\copy2 \user{${v}}}}`, box, clear],
  // To be restored when the group ends.
  [
    (v) => tex`\setbox1=\hbox{\user{${v}}}\begingroup\setbox1=\hbox{}`,
    tex`\endgroup${box}`,
    clear,
  ],
  // On the page that TeX fills.
  [(v) => tex`\user{${v}}`, lists],
  [(v) => tex`\insert100{\hbox{\user{${v}}}}`, lists],
  [
    (v) =>
      tex`\setbox3=\hbox{\user{${v}}}\saveboxresource3 \xdef\saved{\the\lastsavedboxresourceindex}`,
    tex`\show{text(tex.getboxresourcebox(\saved))}`,
  ],
]
for (const [a, b] of [values[1], values[5]])
  for (const [make, read, after] of places) seen(make, a, b, read, after)

// A change in a saved box, two pages after it was saved.
seen(
  (v) => tex`\directlua{tex.box[1].list.value.width = ${v}}`,
  "5",
  "6",
  box,
  { ...clear, before: [tex`\setbox1=\hbox{\user{7, 110, rule(4)}}\ship{}`, ""] }
)
equal(
  tex`\setbox1=\hbox{\user{7, 100, 1}}`,
  tex`\setbox1=\hbox{\user{7, 100, 2}}\directlua{tex.box[1].list.value = 1}`
)

// What no record compares.
for (const body of [
  tex`\setbox1=\hbox{\user{7, 108, {}}}`,
  tex`\setbox1=\hbox{\user{7, 108}}`,
  // The list is still there, but nothing says so.
  tex`\setbox1=\hbox{\user{7, 110, rule(5)}}\directlua{tex.box[1].list.type = 100}`,
  tex`\setbox1=\hbox{\user{7, 100, 5}}\directlua{tex.box[1].list.type = 110}`,
  tex`\setbox1=\hbox{\user{7, 97, rule(5)}}`,
  // A list in itself.
  tex`\setbox1=\hbox{\user{7, 110}}\directlua{local n = tex.box[1].list n.value = n}`,
]) {
  const { records } = runJob(tex`${start}${body}\ship{}\directlua{
  local n = tex.box[1].list n.type = 0 n.value = 0}`)
  assert.equal(records[0].risks & ~3, 64, body)
  cases++
}

// Lists that Lua broke or that are too deep. TeX walks none of them here. The
// record says so, and doesn't hang or fail.
const saved = tex`\setbox1=\hbox{\user{7, 110, list(rule(5), rule(6))}}`
const plain = tex`\setbox1=\hbox{\hbox{\vrule}}`
const change = (code) => tex`\directlua{local n = tex.box[1].list ${code}}`
for (const body of [
  saved + change("node.free(n.value.next)"),
  saved + change("node.free(n.value)"),
  saved + change("n.value.next = n.value"),
  saved + change("n.value.next.next = n.value"),
  tex`\setbox1=\hbox{\user{7, 110, boxes(1, rule(5))}}` +
    change("n.value.list = n.value"),
  tex`\setbox1=\hbox{\user{7, 97, attributes(1, 2)}}` +
    change("local a = n.value.next a.next = a"),
  tex`\setbox1=\hbox{\user{7, 97, attributes(1, 2)}}` +
    change("node.free(n.value.next)"),
  tex`\setbox1=\hbox{\user{7, 110, levels(64, rule(1))}}`,
  tex`\setbox1=\hbox{\user{7, 110, boxes(2000, rule(1))}}`,
  // Neither does it walk others that wait.
  plain + change("n.next = n"),
  plain + change("n.list = n"),
  plain + change("n.next = n.list n.next.next = n"),
  plain +
    change("node.set_attribute(n, 1, 2) local a = n.attr.next a.next = a"),
  // Those of the page that TeX fills, one of inserts and one of what is on it.
  tex`\directlua{local r = rule(5) tex.lists.page_ins_head = r r.next = r}`,
  tex`\directlua{local r = rule(5) tex.lists.page_ins_head = r r.next = rule(6) node.free(r.next)}`,
  tex`\hbox{}\penalty5\hbox{}\directlua{node.free(tex.lists.page_head.next)}`,
  // Until the first record, as TeX typesets this page at the end.
  tex`\hbox{}\penalty5\hbox{}\directlua{local r = tex.lists.page_head local n = r.next
    r.next = r undo = function() r.next = n end}\ship{}\directlua{undo()}`,
  // Another whatsit turns into a user-defined one.
  ...[
    `node.direct.setsubtype(node.direct.todirect(n), new)`,
    `node.direct.setsubtype(node.direct.todirect(n), new + 65536)`,
    `node.direct.setfield(node.direct.todirect(n), "subtype", new)`,
    `node.setfield(n, "subtype", new)`,
    `n.subtype = new`,
  ].map(
    (code) =>
      tex`\setbox1=\hbox{\pdfextension literal{q Q}}` +
      change(`local new = node.subtype("user_defined") ${code}`)
  ),
]) {
  const { records } = runJob(tex`${start}${body}\ship{}\ship{}`)
  assert.ok(records.length > 1, body)
  for (const { risks } of records) assert.equal(risks & ~3, 64, body)
  cases++
}
// Length alone is no reason, also not of a list that many nodes share.
{
  const { records } = runJob(tex`${start}\setbox1=\hbox{\directlua{
    local last = rule(1) node.set_attribute(last, 1, 2)
    local head = last
    for i = 1, 100000 do
      local n = node.copy(last)
      last.next = n n.prev = last last = n
    end
    node.write(user{7, 110, head})
  }}\ship{}\ship{}`)
  assert.deepEqual(
    records.map(({ risks }) => risks & ~3),
    [0, 0]
  )
  cases++
}

// Hyphenation. Lua hyphenates a word on the later page.
const word = tex`\show{breaks("example") .. breaks("words") .. breaks("eample")}`
const exceptions = (v) => tex`\hyphenation{${v}}`
const codes = tex`\directlua{for i = 97, 122 do lang.sethjcode(lang.new(0), i) end}`
const patterns = (v) => tex`\patterns{${v}}`
for (const [make, a, b] of [
  [exceptions, "ex-am-ple", "exam-ple"],
  [exceptions, "ex-am-ple", ""],
  [exceptions, "ex-am-ple wo-rds", "ex-am-ple wor-ds"],
  [exceptions, "ex-am-ple exam-ple", "exam-ple ex-am-ple"],
  // How a word is looked up depends on these codes when it is added.
  [
    (v) => tex`${codes}\hjcode88=${v} ${exceptions("X-ample")}\hjcode88=0 `,
    "101",
    "102",
  ],
  [
    (v) => tex`\directlua{lang.hyphenation(lang.new(0), "${v}")}`,
    "ex-ample",
    "exa-mple",
  ],
  [
    (v) => tex`${exceptions("ex-am-ple")}\directlua{lang.${v}(lang.new(0))}`,
    "clear_hyphenation",
    "id",
  ],
  [patterns, "a1m", "m1p"],
  [patterns, "a1m", ""],
  [
    (v) => tex`${patterns("a1m")}\directlua{lang.${v}(lang.new(0))}`,
    "clear_patterns",
    "id",
  ],
  [(v) => tex`\directlua{lang.patterns(lang.new(0), "${v}")}`, "a1m", "m1p"],
  [
    (v) => tex`${codes}\directlua{local l = lang.new(0)
      lang.sethjcode(l, 88, ${v}) lang.hyphenation(l, "X-ample")
      lang.sethjcode(l, 88, 0)}`,
    "101",
    "102",
  ],
  // The code itself, with an exception for the word that it leads to.
  [
    (v) => tex`${codes}${exceptions("ey-ample")}\directlua{
      lang.sethjcode(lang.new(0), 120, ${v})}`,
    "121",
    "122",
  ],
])
  seen(make, a, b, word)
// Two languages that Lua makes.
for (const [a, b] of [
  ["first", "second"],
  ["second", "id"],
])
  for (const make of [
    (v) => `lang.hyphenation(${v}, "ex-ample")`,
    (v) => `lang.patterns(${v}, "a1m")`,
  ])
    seen(
      (v) => tex`\directlua{first = lang.new() second = lang.new()
        for i = 97, 122 do
          lang.sethjcode(first, i) lang.sethjcode(second, i)
        end
        ${v === "id" ? "" : make(v)}}`,
      a,
      b,
      tex`\show{breaks("example", lang.id(first)) .. " " .. breaks("example", lang.id(second))}`
    )
// Minima are numbers of TeX, so a page that reads one says so itself.
seen(
  (v) => tex`${patterns("x1a m1p")}\lefthyphenmin=${v} `,
  "2",
  "3",
  tex`\show{tex.lefthyphenmin}`
)
equal(
  exceptions("ex-am-ple wo-rds"),
  exceptions("wo-rds") + exceptions("ex-am-ple")
)
equal(exceptions("ex-am-ple"), exceptions("exam-ple") + exceptions("ex-am-ple"))
equal(
  exceptions(""),
  tex`${exceptions("ex-am-ple")}\directlua{lang.clear_hyphenation(lang.new(0))}`
)

// Links that a preview can't follow. The page with one says so.
const link = (action) =>
  tex`\setbox1=\hbox{\pdfextension startlink ${action}\vrule width 9pt height 9pt\pdfextension endlink}`
const act = (v) => link(tex`user{/Subtype/Link/A<<${v}>>}`)
const ship = tex`\ship{\copy1 }`
for (const [make, a, b] of [
  [act, "/S/Named/N/NextPage", "/S/Named/N/PrevPage"],
  [act, "/S/GoToR/F(a (1).pdf)/D(R)", "/S/GoToR/F(a (2).pdf)/D(R)"],
  [act, "/S/Launch/F(a.txt)", "/S/Launch/F(b.txt)"],
  [act, "/S/JavaScript/JS(app.beep(0))", "/S/JavaScript/JS(app.beep(1))"],
  [
    act,
    "/S/URI/URI(https://example.org)/IsMap true",
    "/S/URI/URI(https://example.org)/IsMap false",
  ],
  [link, "goto file{a.pdf} name{b}", "goto file{a.pdf} name{c}"],
  [link, "goto file{a.pdf} page 2 {/Fit}", "goto file{b.pdf} page 2 {/Fit}"],
  [link, "goto page 2 {/Fit}", "goto page 3 {/Fit}"],
  [link, "goto num 2", "goto num 3"],
  [
    link,
    "goto file{a.pdf} name{b} newwindow",
    "goto file{a.pdf} name{b} nonewwindow",
  ],
  [link, "goto file{a.pdf} name{b} newwindow", "goto file{a.pdf} name{b}"],
  [
    link,
    "goto file{a.pdf} struct {(a)} name{b}",
    "goto file{a.pdf} struct {(b)} name{b}",
  ],
])
  // An open destination stays in the boundary.
  seen(make, a, b, ship, a.startsWith("goto num") ? {} : clear)
{
  const at = (action) =>
    runJob(start + link(action) + tex`\ship{\box1}`).pages[0]
  const of = (text) => at(tex`user{/Subtype/Link/A<<${text}>>}`)
  assert.equal(
    of("/S/Named/N/NextPage").unfollowed[0].action,
    "/Subtype/Link/A<</S/Named/N/NextPage>>"
  )
  for (const action of [
    "goto file{a.pdf} name{b}",
    "goto page 2 {/Fit}",
    "goto num 3",
    "goto file{a.pdf} page 2 {/Fit} newwindow",
    "goto file{a.pdf} struct {(s)} name{b} nonewwindow",
    "goto struct name{s} page 2 {/Fit}",
    "goto struct num 4 num 3",
    // In a string nothing is a reference or a comment.
    "goto file{a 12 0 R.pdf} name{50% (12 0 R}",
    "goto file{a\0b.pdf} name{c\0}",
  ]) {
    const { unfollowed, unsupported } = at(action)
    assert.deepEqual([unfollowed[0].action, unsupported], [action, []])
  }
  // LuaTeX writes these tokens as they are.
  for (const [action, raw] of [
    ["goto page 1 {/XYZ 12 0 R}", "/XYZ 12 0 R"],
    ["goto file{a.pdf} page 2 {/Fit%}", "/Fit%"],
    ["goto file{a.pdf} struct {12 0 R} name{b}", "12 0 R"],
    ["goto page 1 {/XYZ 12 0 R{}}", "/XYZ 12 0 R{}"],
  ]) {
    const { unfollowed, unsupported } = at(action)
    assert.deepEqual([unfollowed[0].action, unsupported], [action, [raw]])
  }
  // A link that can be followed is in no other list.
  const { links, unfollowed } = of("/S/URI/URI(https://example.org)")
  assert.deepEqual([links.length, unfollowed], [1, undefined])
  // What an object has in it is not in the record.
  for (const text of [
    "/S/JavaScript/JS 12 0 R",
    "/S/GoTo/D[1 0 R/Fit]",
    "/S/Named/N/NextPage%(",
    "/S/Launch/F(a",
  ]) {
    const page = of(text)
    assert.deepEqual(
      [page.unsupported.length, page.unfollowed],
      [1, undefined],
      text
    )
  }
  cases++
}
// Fields of an action that don't fit together, which only Lua can set.
for (const [action, code, page] of [
  [`goto page 1 {/Fit${" ".repeat(200)}}`, "named_id = 1", ship],
  [`goto file{a.pdf} page 1 {/Fit${" x".repeat(200)}}`, "named_id = 1", ship],
  // LuaTeX itself can't write these.
  ["goto num 2000000000", "named_id = 1"],
  ["goto file{a.pdf} name{b}", "struct_id = 2000000000"],
]) {
  const { records, pages } = runJob(
    start +
      link(action) +
      change(`n.action.${code}`) +
      tex`\ship{}${page ?? tex`\ship{}`}`
  )
  assert.deepEqual(
    records.map(({ risks }) => risks & ~3),
    [64, 64],
    action
  )
  assert.equal(pages[1].unfollowed, undefined)
  cases++
}
process.exitCode = 0
console.log(`${cases} saved states over two runs OK`)
