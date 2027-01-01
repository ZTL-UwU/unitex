// One oracle image, no checkpoint store. Save at a randomly selected wait,
// advance to the next shipout, undo only marked writes and replay. Check
// *all* output bytes including caches, the partial PDF and final close.
import { marks } from "../protocol.mjs"

function same(a, b, what) {
  if (a.length !== b.length)
    throw Error(what + " length " + a.length + " vs " + b.length)
  for (let i = 0; i < a.length; i++)
    if (a[i] !== b[i]) throw Error(what + " differs at " + i)
}

function files(FS) {
  const nodes = new Map(),
    original = new Map()
  const { open } = FS
  FS.open = function (path, flags, ...rest) {
    const writable = typeof flags === "string" ? flags !== "r" : flags & 3
    if (writable && typeof path === "string") {
      const old = FS.analyzePath(path)
      if (old.exists && FS.isFile(old.object.mode) && !original.has(old.path))
        original.set(old.path, copy(old.object))
    }
    const s = open.call(this, path, flags, ...rest)
    if (writable && FS.isFile(s.node.mode)) nodes.set(s.path, s.node)
    return s
  }
  function copy(node) {
    return node.contents?.slice(0, node.usedBytes) ?? new Uint8Array()
  }
  return {
    save: () => new Map(Array.from(nodes, ([p, node]) => [p, copy(node)])),
    restore(saved) {
      for (const [p, node] of nodes) {
        const bytes = saved.get(p) ?? original.get(p)
        if (bytes) {
          node.contents = bytes.slice()
          node.usedBytes = bytes.length
        } else FS.unlink(p)
        if (!saved.has(p)) nodes.delete(p)
      }
    },
    compare(saved) {
      if (saved.size !== nodes.size) throw Error("output count")
      for (const [p, data] of saved) {
        const n = nodes.get(p)
        same(n.contents?.subarray(0, n.usedBytes) ?? new Uint8Array(), data, p)
      }
    },
  }
}

export function replay(h, name, samples, limit, check) {
  const { api, m } = h,
    out = files(m.FS)
  let seed = 12345,
    restores = 0,
    paragraphs = 0,
    pages = 0,
    shadow
  const random = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * n)
  }
  const last = Math.min(limit, { fpga: 263, howell: 177, hott: 462 }[name])
  const draws = new Uint32Array(last)
  for (let i = 0; i < samples; i++) draws[1 + random(last - 1)]++
  // marks.py uses 16- and 32-bit stores. A write in the last heap block
  // can set up to three more bytes in the reserved mark table. Clear that
  // padding too so the full-memory comparison starts from identical marks.
  function clearMarks(flags) {
    const end = flags.byteOffset + flags.length
    m.HEAPU8.fill(0, flags.byteOffset, end + 3)
  }
  function sync(restore) {
    const heap = m.HEAPU8
    if (!shadow || shadow.length < heap.length) {
      const next = new Uint8Array(heap.length)
      if (shadow) next.set(shadow)
      else {
        clearMarks(marks(m))
        next.set(heap)
      }
      shadow = next
    }
    const flags = marks(m)
    const from = restore ? shadow : heap,
      to = restore ? heap : shadow
    for (let i = 0; i < flags.length;) {
      if (!flags[i]) {
        i++
        continue
      }
      const start = i
      while (flags[i]) i++
      to.set(from.subarray(start * 256, i * 256), start * 256)
    }
    clearMarks(flags)
    check?.(shadow, heap, pages)
  }
  function advance() {
    let r
    do {
      r = h.step()
    } while (!r.page && r.reason !== "end")
    return r
  }
  let current = h.step(true)
  while (current.reason !== "end") {
    if (!current.page) {
      current = h.step()
      continue
    }
    pages++
    if (pages === limit) break
    const n = draws[pages] ?? 0
    // Half the time select a paragraph wait inside this interval. Roll
    // forward the oracle on each candidate until a random one is retained.
    let saved,
      isParagraph = false
    function take() {
      sync(false)
      saved = { host: api.save(), files: out.save() }
    }
    if (n || pages === last) take()
    else if (check) sync(false)
    let choose = n && random(2) ? 1 + random(3) : 0
    do {
      current = h.step()
      if (choose && !current.page && current.reason !== "end") {
        take()
        isParagraph = true
        choose--
      }
    } while (!current.page && current.reason !== "end")
    if (!saved) continue
    const expected = out.save()
    for (let i = 0; i < (pages === last ? 1 : n); i++) {
      sync(true)
      out.restore(saved.files)
      api.restore(saved.host)
      const replayed = advance()
      out.compare(expected)
      if (current.reason !== replayed.reason) throw Error("wait mismatch")
      if (current.page) {
        same(
          replayed.page.bytes,
          current.page.bytes,
          "glyphs on " + (pages + 1)
        )
        for (const key of [
          "links",
          "destinations",
          "missing",
          "callbacks",
          "reads",
        ])
          if (
            JSON.stringify(current.page[key]) !==
            JSON.stringify(replayed.page[key])
          )
            throw Error(key + " on " + (pages + 1))
        if (JSON.stringify(replayed.record) !== JSON.stringify(current.record))
          throw Error("record on " + (pages + 1))
        restores++
        if (isParagraph) paragraphs++
      } else {
        for (const key of ["tail", "writes", "status"])
          if (JSON.stringify(current[key]) !== JSON.stringify(replayed[key]))
            throw Error("closing " + key)
      }
    }
  }
  if (restores !== samples || pages !== last)
    throw Error("incomplete " + JSON.stringify({ pages, restores }))
  return { pages, restores, paragraphs }
}
