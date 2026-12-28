// SPDX-License-Identifier: GPL-2.0-or-later
// Synchronous adapter for live.mjs. It neither schedules TeX nor retains
// checkpoints. Attach after mounting the inputs, before callMain.
import { reader } from "./sources.mjs"

const text = new TextDecoder()
const bp = 72 / (72.27 * 65536)
const reasons = ["end", "explicit", "tick", "line", "paragraph", "page"]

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

// Retain the bytes when they are written. A file can be truncated twice
// during one command, so a diff at the next pause would lose a generation.
function outputs(FS, include) {
  const { open, write, doTruncate } = FS
  let generation = new Map(),
    writes = []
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
  FS.open = function (path, flags, ...rest) {
    const before = writes.length
    const stream = open.call(this, path, flags, ...rest)
    if (
      writes.length === before &&
      include(stream.path) &&
      (typeof flags === "string" ? flags.startsWith("w") : flags & 512)
    )
      reset(stream.path)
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
      const result = writes
      writes = []
      return result
    },
    save: () => ({ generation: new Map(generation), writes: writes.slice() }),
    restore(saved) {
      generation = new Map(saved.generation)
      writes = saved.writes.slice()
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

function decode(heap, p, n) {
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
  const links = rows.pop(),
    boundary = rows.pop()
  return { rows, links, boundary }
}

export function attach(
  m,
  {
    sources = new Map(),
    onLine,
    recording = true,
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
    bindings = []
  m.recording = recording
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
        const writes = files.take()
        const sent = page
        page = empty()
        onPage?.({ ...sent, number: a, writes })
        break
      }
      case 4:
      case 5: {
        const value = string()
        const url = kind === 5 ? target(heap.subarray(p, p + n)) : undefined
        const to = kind === 4 ? { destination: value } : url ? { url } : null
        if (to)
          page.links.push({
            box: { x: a * bp, y: b * bp, width: c * bp, height: d * bp },
            to,
          })
        else page.unsupported.push(value)
        break
      }
      case 6:
        page.destinations.push({ name: string(), x: a * bp, y: b * bp })
        break
      case 7: {
        const streams = bindings
        bindings = []
        onRecord?.({ risks: a, streams, ...(n ? decode(heap, p, n) : {}) })
        break
      }
      case 10:
        bindings.push({
          stream: a,
          path: m.FS.streams[b].path,
          ...(d ? { readAt: c } : {}),
        })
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
      return {
        reason: "end",
        reasons: ["end"],
        status,
        writes: files.take(),
        tail: page,
      }
    },
    save() {
      return {
        streams: streams.save(),
        files: files.save(),
        page: structuredClone(page),
        stack: m.stackSave(),
      }
    },
    restore(state) {
      bindings = []
      m.stackRestore(state.stack)
      streams.restore(state.streams)
      files.restore(state.files)
      page = structuredClone(state.page)
    },
  }
}
