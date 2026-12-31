// SPDX-License-Identifier: GPL-2.0-or-later
// Synchronous adapter for luatex.mjs. It neither schedules TeX nor retains
// checkpoints. Attach after mounting the inputs, before callMain.
import { reader } from "./sources.mjs"

const text = new TextDecoder()
const bp = 72 / (72.27 * 65536)
const reasons = ["end", "explicit", "tick", "line", "paragraph", "page"]

// Indexed by lua_Origin in the patch. A chunk's name is never its origin.
const origins = [
  "other",
  "file",
  "buffer",
  "direct",
  "late",
  "virtual",
  "register",
  "string",
  "reader",
]

// For pure policies only. Cache short TeX chunks by all their inputs. Use
// one UTF-16 code unit per byte, including NUL and malformed UTF-8.
export function cacheLua(trust) {
  const accepted = new Set()
  return (chunk) => {
    const { kind, name, bytes } = chunk
    if (
      (kind !== "direct" && kind !== "late" && kind !== "virtual") ||
      name.length + bytes.length > 1024
    )
      return trust(chunk)
    const key =
      kind +
      ":" +
      name.length +
      ":" +
      name +
      String.fromCharCode.apply(null, bytes)
    if (accepted.has(key)) return true
    if (trust(chunk) !== true) return false
    if (accepted.size === 4096) accepted.clear()
    accepted.add(key)
    return true
  }
}

function luaChunks(m, trust) {
  // A Lua reader can load other chunks while the parser is asking for
  // bytes. Nothing can pause at a checkpoint inside a call to lua_load.
  const stack = []
  function string(p) {
    p >>>= 0
    const heap = m.HEAPU8
    return text.decode(heap.subarray(p, heap.indexOf(0, p)))
  }
  return {
    begin(id, name) {
      stack.push({
        kind: origins[id],
        name: string(name),
        callers: [],
        bytes: new Uint8Array(0),
        length: 0,
      })
    },
    caller(source, line, defined, file, tail) {
      stack.at(-1).callers.push({
        source: string(source),
        line,
        defined,
        file: !!file,
        tail: !!tail,
      })
    },
    write(p, n) {
      p >>>= 0
      n >>>= 0
      const chunk = stack.at(-1)
      const size = chunk.length + n
      // Bound memory even for a reader producing an endless comment.
      if (!chunk.bytes || size > 32 * 1024 * 1024) {
        chunk.bytes = null
        return
      }
      if (size > chunk.bytes.length) {
        const bytes = new Uint8Array(Math.max(size, chunk.bytes.length * 2))
        bytes.set(chunk.bytes)
        chunk.bytes = bytes
      }
      chunk.bytes.set(m.HEAPU8.subarray(p, p + n), chunk.length)
      chunk.length = size
    },
    end() {
      const { kind, name, callers, bytes, length } = stack.pop()
      if (!kind || !bytes) return false
      try {
        return (
          trust({
            kind,
            name,
            callers,
            bytes: bytes.subarray(0, length),
            binary: bytes[0] === 27,
          }) === true
        )
      } catch {
        // A policy failure must not change what Lua does.
        return false
      }
    },
  }
}

export function marks(m) {
  return m.HEAPU8.subarray(1024, 1024 + m.HEAPU8.length / 256)
}

export function insert(m, line) {
  if (/[\r\n\0]/.test(line)) throw Error("Expected one TeX line")
  const bytes = new TextEncoder().encode(line)
  const p = m._malloc(bytes.length)
  if (!p) throw Error("Could not allocate TeX input")
  try {
    m.HEAPU8.set(bytes, p)
    m.markBytes(p, bytes.length)
    if (!m._host_insert(p, bytes.length)) throw Error("Cannot insert here")
  } finally {
    m._free(p)
  }
}

// Retain the bytes when they are written, and record auxiliary paths opened
// for reading so a host can prove no later page reads back changed bytes.
function outputs(FS, include) {
  const { open, read, stat, write, doTruncate } = FS
  let generation = new Map(),
    writes = [],
    reads = new Set()
  function reset(path) {
    const id = (generation.get(path) ?? 0) + 1
    generation.set(path, id)
    writes.push({ path, generation: id, truncate: true })
  }
  FS.doTruncate = function (stream, node, length) {
    const result = doTruncate.call(this, stream, node, length)
    const path = FS.getPath(node)
    if (include(path)) {
      if (length) throw Error("Unsupported partial truncation")
      reset(path)
    }
    return result
  }
  function probe(path) {
    if (typeof path !== "string") return
    const absolute = path.startsWith("/") ? path : FS.cwd() + "/" + path
    if (!include(absolute) && !absolute.includes("/../")) return
    const info = FS.analyzePath(path)
    const resolved =
      info.path ?? (info.parentPath && info.parentPath + "/" + info.name)
    if (resolved && include(resolved)) reads.add(resolved)
  }
  FS.stat = function (path, ...rest) {
    probe(path)
    return stat.call(this, path, ...rest)
  }
  FS.read = function (stream, ...rest) {
    if (include(stream.path)) reads.add(stream.path)
    return read.call(this, stream, ...rest)
  }
  FS.open = function (path, flags, ...rest) {
    const before = writes.length
    const readable =
      typeof flags === "string"
        ? flags.startsWith("r") || flags.includes("+")
        : (flags & 3) !== 1
    let stream
    try {
      stream = open.call(this, path, flags, ...rest)
    } catch (e) {
      if (readable) probe(path)
      throw e
    }
    if (include(stream.path)) {
      if (
        writes.length === before &&
        (typeof flags === "string" ? flags.startsWith("w") : flags & 512)
      )
        reset(stream.path)
      if (readable) reads.add(stream.path)
    }
    return stream
  }
  FS.write = function (stream, b, p, n, pos, ...rest) {
    const count = write.call(this, stream, b, p, n, pos, ...rest)
    const path = stream.path
    if (count && include(path)) {
      const at = pos ?? stream.position - count
      writes.push({
        path,
        generation: generation.get(path) ?? 0,
        at,
        bytes: new Uint8Array(b.subarray(p, p + count)),
      })
    }
    return count
  }
  return {
    take() {
      const result = { writes, reads: [...reads] }
      writes = []
      reads = new Set()
      return result
    },
    save: () => ({
      generation: new Map(generation),
      writes: writes.slice(),
      reads: [...reads],
    }),
    restore(saved) {
      generation = new Map(saved.generation)
      writes = saved.writes.slice()
      reads = new Set(saved.reads)
    },
  }
}

function empty() {
  return {
    missing: [],
    callbacks: [],
    links: [],
    destinations: [],
    unsupported: [],
  }
}

// Accept only a complete URI action. PDF strings are byte strings, so
// unescape octal and line continuations before decoding the UTF-8 URL.
function target(bytes) {
  let at = 0
  const whitespace = (b) =>
    b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32
  function take(token) {
    while (whitespace(bytes[at])) at++
    for (let i = 0; i < token.length; i++)
      if (bytes[at + i] !== token.charCodeAt(i)) return false
    at += token.length
    return true
  }
  function literal() {
    if (!take("(")) return
    const raw = []
    let depth = 1
    while (at < bytes.length) {
      let b = bytes[at++]
      if (b === 92) {
        if (at === bytes.length) return
        b = bytes[at++]
        if (b === 13 || b === 10) {
          if (b === 13 && bytes[at] === 10) at++
          continue
        }
        if (b >= 48 && b <= 55) {
          b -= 48
          for (let n = 1; n < 3 && bytes[at] >= 48 && bytes[at] <= 55; n++)
            b = b * 8 + bytes[at++] - 48
        } else {
          const escape = "nrtbf".indexOf(String.fromCharCode(b))
          if (escape >= 0) b = [10, 13, 9, 8, 12][escape]
        }
      } else if (b === 40) depth++
      else if (b === 41 && --depth === 0) {
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(raw)
          )
        } catch {
          return
        }
      } else if (b === 13) {
        if (bytes[at] === 10) at++
        b = 10
      }
      raw.push(b)
    }
  }
  if (take("/Subtype") && !take("/Link")) return
  if (!take("/A") || !take("<<")) return
  let type = false,
    uri = false,
    url
  while (!take(">>")) {
    if (!type && take("/Type")) {
      if (!take("/Action")) return
      type = true
    } else if (!uri && take("/S")) {
      if (!take("/URI")) return
      uri = true
    } else if (url === undefined && take("/URI")) {
      url = literal()
      if (url === undefined) return
    } else return
  }
  take("")
  if (uri && at === bytes.length) return url
}

// Whether an action is constant text. One with a reference, such as `12 0 R`,
// also depends on what that object has, which no record compares.
function isConstant(bytes) {
  // One character per byte. Strings can hold anything, so they go first.
  let rest = ""
  for (let at = 0; at < bytes.length; at++) {
    if (bytes[at] !== 40) {
      rest += String.fromCharCode(bytes[at])
      continue
    }
    let depth = 1
    while (depth > 0) {
      if (++at >= bytes.length) return false
      if (bytes[at] === 92) at++
      else if (bytes[at] === 40) depth++
      else if (bytes[at] === 41) depth--
    }
    rest += " "
  }
  // A comment could hide a parenthesis from this reader or show one to it.
  return !/[%\\)]/.test(rest) && !/(^|[\0\s\]>])R($|[\0\s/<>[\]{}])/.test(rest)
}

function decodeRows(heap, p, n) {
  const words = new Uint32Array(heap.buffer, p, n * 6)
  const rows = []
  for (let i = 0; i < words.length; i += 6) {
    const start = words[i + 4],
      length = words[i + 5]
    const key = start
      ? text.decode(heap.subarray(start, start + length))
      : words[i]
    rows.push({ key, flags: words[i + 1], lo: words[i + 2], hi: words[i + 3] })
  }
  return rows
}

function decode(heap, p, n) {
  const rows = decodeRows(heap, p, n)
  const pdfFinal = rows.pop(),
    links = rows.pop(),
    boundary = rows.pop()
  return { rows, links, boundary, pdfFinal }
}

export function attach(
  m,
  {
    sources = new Map(),
    onLine,
    recording = true,
    trustLua,
    auxiliary = (path) =>
      path.startsWith("/doc/") && !/\.(pdf|log)$/.test(path),
    onPage,
    onParagraph,
    onRecord,
  } = {}
) {
  const streams = reader(m, sources, onLine)
  const files = outputs(m.FS, auxiliary)
  let page = empty(),
    bindings = [],
    auxLines = []
  m.recording = recording
  m.luaChunks = trustLua && luaChunks(m, trustLua)
  m.event = (kind, p, n, a, b, c, d) => {
    const heap = m.HEAPU8
    const string = () => text.decode(heap.subarray(p, p + n))
    switch (kind) {
      case 1:
        page.missing.push(string())
        break
      case 2:
        page.callbacks.push({ name: string(), type: a })
        break
      case 3: {
        const { writes, reads } = files.take()
        const sent = page
        page = empty()
        onPage?.({ ...sent, number: a, writes, reads })
        break
      }
      case 4:
      case 5:
      case 14: {
        const value = string()
        const bytes = heap.subarray(p, p + n)
        const box = { x: a * bp, y: b * bp, width: c * bp, height: d * bp }
        const url = kind === 5 ? target(bytes) : undefined
        if (kind === 4) page.links.push({ box, to: { destination: value } })
        else if (url) page.links.push({ box, to: { url } })
        else if (kind === 14 || isConstant(bytes))
          // A host may restore a page that it copied without this field.
          (page.unfollowed ??= []).push({ box, action: value })
        else page.unsupported.push(value)
        break
      }
      case 15:
        // Text that an action of kind 14 has in it as it is.
        if (!isConstant(heap.subarray(p, p + n)))
          page.unsupported.push(string())
        break
      case 6:
        page.destinations.push({ name: string(), x: a * bp, y: b * bp })
        break
      case 7: {
        const streams = bindings
        const lineWrites = auxLines
        bindings = []
        auxLines = []
        onRecord?.({
          risks: a,
          errors: b,
          streams,
          auxLines: lineWrites,
          ...(n ? decode(heap, p, n) : {}),
        })
        break
      }
      case 10:
        bindings.push({
          stream: a,
          path: m.FS.streams[b].path,
          ...(d ? { readAt: c } : {}),
        })
        break
      case 11: {
        const path = m.FS.streams[b].path
        if (!auxLines.some((x) => x.level === a && x.path === path))
          auxLines.push({ level: a, key: 0x80030000 + a, path })
        break
      }
      case 12:
        page.close = {
          risks: a,
          errors: b,
          keys: decodeRows(heap, p, n).map((r) => r.key),
        }
        break
      case 13:
        if (page.close) Object.assign(page.close, { risks: a, errors: b })
        break
      case 8:
        onParagraph?.({ tag: a, bytes: heap.slice(p, p + n) })
        break
      case 9:
        page.bytes = heap.slice(p, p + n)
        page.tag = a
        break
      default:
        throw Error("Unknown LuaTeX event")
    }
  }
  return {
    step(args) {
      let status
      try {
        status = args ? m.callMain(args) : m._host_go_on()
        const wait = m._host_waits()
        if (wait) {
          const met = reasons.slice(1).filter((_, i) => wait & (1 << i))
          return { reason: met.at(-1), reasons: met }
        }
      } catch (e) {
        if (e.name !== "ExitStatus") throw e
        status = e.status
      }
      const { writes, reads } = files.take()
      return {
        reason: "end",
        reasons: ["end"],
        status,
        writes,
        tail: { ...page, reads, auxLines },
      }
    },
    save() {
      return {
        streams: streams.save(),
        files: files.save(),
        page: structuredClone(page),
        auxLines: structuredClone(auxLines),
        stack: m.stackSave(),
      }
    },
    restore(state) {
      m.luaChunks = trustLua && luaChunks(m, trustLua)
      bindings = []
      auxLines = structuredClone(state.auxLines)
      m.stackRestore(state.stack)
      streams.restore(state.streams)
      files.restore(state.files)
      page = structuredClone(state.page)
    },
  }
}
