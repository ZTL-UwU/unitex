import { start } from "../texlive.mjs"
import { attach, cacheLua } from "../protocol.mjs"
import { source } from "../sources.mjs"

const decoder = new TextDecoder()
const encode = (s) => new TextEncoder().encode(s)
const now = () => performance.now()

export async function book(
  {
    name,
    recording = true,
    // Fixed test fixtures only. Exercise the bridge on every load.
    trustLua = cacheLua(() => true),
    draft = false,
    onParagraph,
    paragraphs = false,
    edits = [],
  },
  read,
  create
) {
  Date.now = () => 1772323200000
  const { main, env, sizes, files } = JSON.parse(
    decoder.decode(await read(name + ".json"))
  )
  const data = await read(name + ".bin"),
    assets = new Map()
  let at = 0
  for (const [p, n] of files) {
    assets.set(p, data.subarray(at, at + n))
    at += n
  }
  for (const { path, start, end, insert } of edits) {
    const key = "/doc/" + path
    const previous = decoder.decode(assets.get(key))
    assets.set(
      key,
      encode(previous.slice(0, start) + insert + previous.slice(end))
    )
  }
  const tree = new Map(sizes)
  const format = "/texmf-dist/web2c/lualatex.fmt"
  assets.set(format, await read("lualatex.fmt"))
  tree.set(format, assets.get(format).length)
  const module = await WebAssembly.compile(await read("luatex.wasm"))
  let log = ""
  const print = (line) => {
    log = (log + "\n" + line).slice(-2500)
  }
  const m = start(create, module, {
    env,
    sizes: tree,
    print,
    read(p) {
      if (!assets.has(p)) throw Error("missing " + p)
      return assets.get(p)
    },
  })
  const { FS } = m
  for (const path of [
    "page-list.lua",
    "page-list-walk.lua",
    "page-list-fonts.lua",
    "page-list-drawings.lua",
  ])
    FS.writeFile(path, await read(path))
  const script = decoder.decode(await read("pages.lua"))
  const timed = script.replace(
    "local bytes = list.page",
    "tex.host_list('',-1,false) local bytes = list.page"
  )
  if (timed === script) throw Error("No page list to time in pages.lua")
  FS.writeFile("pages.lua", timed)
  const hooks =
    // The first is for boxes that the preamble saves.
    String.raw`\directlua{dofile("page-list.lua")}` +
    String.raw`\AddToHook{begindocument/end}{\directlua{dofile("pages.lua")}}` +
    (paragraphs
      ? String.raw`\AddToHook{para/begin}{\directlua{tex.host_wait()}}`
      : "")
  const sources = new Map()
  for (const [p, content] of assets)
    if (p.startsWith("/doc/")) {
      FS.mkdirTree(p.slice(0, p.lastIndexOf("/")))
      const bytes =
        p === "/doc/" + main ? encode(hooks + decoder.decode(content)) : content
      FS.writeFile(p, bytes)
      if (p.endsWith(".tex")) sources.set(p, source(bytes))
    }
  let page,
    record,
    pages = 0,
    links = 0,
    destinations = 0,
    unknown = 0,
    entries = 0
  const api = attach(m, {
    onParagraph,
    trustLua,
    sources,
    recording,
    auxiliary: (p) => p.startsWith("/doc/") && !/\.(pdf|log)$/.test(p),
    onPage(p) {
      page = p
      pages++
      links += p.links.length
      destinations += p.destinations.length
      unknown += p.unsupported.length
    },
    onRecord(r) {
      record = r
      entries += r.rows?.length ?? 0
    },
  })
  const event = m.event
  let lists = 0,
    records = 0,
    begin
  m.event = (kind, p, n, a, ...rest) => {
    if (kind === 9 && a === -1) {
      begin = now()
      return
    }
    const start = kind === 7 ? now() : 0
    event(kind, p, n, a, ...rest)
    if (kind === 9) lists += now() - begin
    if (kind === 7) records += now() - start
  }
  const args = [
    "-no-shell-escape",
    "-interaction=nonstopmode",
    "-progname=lualatex",
    "-fmt=lualatex",
    ...(draft ? ["-draftmode"] : []),
    main,
  ]
  function step(first) {
    page = record = undefined
    let result
    try {
      result = api.step(first ? args : undefined)
    } catch (e) {
      throw Error(log + "\n" + e.stack, { cause: e })
    }
    if (result.status) throw Error(log + "\nexit " + result.status)
    if (page && !page.bytes) throw Error("No list at " + page.number)
    return { ...result, page, record }
  }
  return {
    m,
    api,
    step,
    main,
    stats: () => ({
      pages,
      links,
      destinations,
      unknown,
      entries,
      lists,
      records,
    }),
  }
}

export function run(h, limit = Infinity, visit = () => {}) {
  const start = now()
  for (let first = true; ; first = false) {
    const result = h.step(first)
    visit(result)
    if (result.reason === "end" || result.page?.number >= limit) break
  }
  return { ...h.stats(), ms: Math.round(now() - start) }
}
