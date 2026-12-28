// SPDX-License-Identifier: GPL-2.0-or-later
// Synchronous adapter for live.mjs. It neither schedules TeX nor retains
// checkpoints. Attach after mounting the inputs, before callMain.
import { reader } from "./sources.mjs"

const text = new TextDecoder()
const bp = 72 / (72.27 * 65536)
const reasons = ["end", "explicit", "tick", "line", "paragraph", "page"]

export function marks(m) {
  return m.dirty ?? m.HEAPU8.subarray(1024, 1024 + m.HEAPU8.length / 256)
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

// LuaTeX's user actions carry PDF syntax. Accept the literal URI form
// produced by hyperref. Preserve unknown actions and refuse reuse.
function target(action) {
  const uri = /\/S\s*\/URI\b[^]*?\/URI\s*\(((?:[^()\\]|\\.)*)\)/.exec(action)
  return uri?.[1].replace(/\\([()\\]|[0-7]{1,3})/g, (_, s) =>
    s.length === 1 && /[()\\]/.test(s) ? s : String.fromCharCode(parseInt(s, 8))
  )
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
  let page = empty()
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
        onPage?.({ ...page, number: a, writes })
        page = empty()
        break
      }
      case 4:
      case 5: {
        const value = string()
        const url = kind === 5 ? target(value) : undefined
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
      case 7:
        onRecord?.({ risks: a, ...(n ? decode(heap, p, n) : {}) })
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
        if (wait) return { reason: reasons[wait] }
      } catch (e) {
        if (e.name !== "ExitStatus") throw e
        status = e.status
      }
      return { reason: "end", status, writes: files.take(), tail: page }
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
      m.stackRestore(state.stack)
      streams.restore(state.streams)
      files.restore(state.files)
      page = structuredClone(state.page)
    },
  }
}
