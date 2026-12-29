import { mount } from "./mount.mjs"
import { attach } from "../protocol.mjs"
import { source } from "../sources.mjs"

const decoder = new TextDecoder()
const encode = (s) => new TextEncoder().encode(s)
const now = () => performance.now()

export async function book(
  {
    name,
    variant = "live",
    recording = true,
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
  const original = variant === "host"
  const tree = new Map(sizes)
  if (!original) {
    const format = "/texmf-dist/web2c/lualatex.fmt"
    const bytes = await read("live-lualatex.fmt")
    assets.set(format, bytes)
    tree.set(format, bytes.length)
  }
  const module = await WebAssembly.compile(await read(variant + ".wasm"))
  let log = ""
  const print = (line) => {
    log = (log + "\n" + line).slice(-2500)
  }
  const m = create({
    thisProgram: "/usr/bin/luahbtex",
    stdin: () => null,
    print,
    printErr: print,
    instantiateWasm(imports, done) {
      return done(new WebAssembly.Instance(module, imports), module)
    },
    preRun: [(m) => Object.assign(m.ENV, env)],
  })
  const { FS } = m
  for (const dir of ["/usr/bin", "/doc", "/home/user", "/var/lib/texmf"])
    FS.mkdirTree(dir)
  FS.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
  mount(FS, tree, (p) => {
    if (!assets.has(p)) throw Error("missing " + p)
    return assets.get(p)
  })
  FS.chdir("/doc")
  for (const path of ["rtex-dl.lua", "rtex-dl-walk.lua", "rtex-dl-fonts.lua"])
    FS.writeFile(path, await read(path))
  const script = decoder
    .decode(await read("pages.lua"))
    .replace(
      "local bytes = dl.page_binary",
      "tex.host_list('',-1,false) local bytes = dl.page_binary"
    )
  // The control has the same traversal but no native byte callback.
  const control = `
    tex.host_tag = function() return 0 end
    tex.host_list = function(bytes,tag)
      if tag == -1 then return end
      local f = assert(io.open("control.bin","wb"))
      f:write(bytes)
      f:close()
      tex.host_wait()
    end
  `
  FS.writeFile("pages.lua", (original ? control : "") + script)
  const hooks =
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
    sources,
    recording,
    auxiliary: (p) =>
      !original && p.startsWith("/doc/") && !/\.(pdf|log)$/.test(p),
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
    if (original && result.reason !== "end") {
      page = { number: ++pages, bytes: FS.readFile("control.bin") }
    }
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
