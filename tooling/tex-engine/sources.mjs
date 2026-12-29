// SPDX-License-Identifier: GPL-2.0-or-later
// Immutable source versions. The final offset is EOF, including for an
// unterminated line. A CRLF belongs to one line, even across a checkpoint.
export function source(bytes) {
  const starts = [0]
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10) i++
    else if (bytes[i] !== 13 && bytes[i] !== 10) continue
    starts.push(i + 1)
  }
  if (starts.at(-1) !== bytes.length) starts.push(bytes.length)
  return { bytes, starts }
}

function equal(a, b, start, end, shift) {
  if (start + shift < 0 || end + shift > b.length) return false
  for (let i = start; i < end; i++) if (a[i] !== b[i + shift]) return false
  return true
}

// Never replace TeX's buffered line. Either every byte read so far agrees,
// or the entire last line and all following input agree at a line boundary.
export function move(old, next, line) {
  if (old === next) return line
  const end = old.starts[line]
  if (next.starts[line] === end && equal(old.bytes, next.bytes, 0, end, 0))
    return line
  const to = line + next.starts.length - old.starts.length
  const shift = next.bytes.length - old.bytes.length
  const start = old.starts[line - 1]
  if (
    to > 0 &&
    next.starts[to - 1] === start + shift &&
    equal(old.bytes, next.bytes, start, old.bytes.length, shift)
  )
    return to
  throw Error("Source edit overlaps buffered input")
}

export function reader(m, sources, onLine) {
  const { FS } = m
  const positions = new WeakMap()
  m.sourceLine = (fd, p, capacity, reading) => {
    const stream = FS.streams[fd]
    const file = sources.get(stream.path)
    if (!file) return -2
    if (reading)
      throw Error("Cannot checkpoint a registered source opened with openin")
    const line = positions.get(stream) ?? 0
    const { bytes, starts } = file
    const start = starts[line],
      end = starts[line + 1]
    if (end === undefined) return -1
    let stop = end
    if (bytes[stop - 1] === 10) stop--
    if (bytes[stop - 1] === 13 && stop > start) stop--
    const n = stop - start
    if (n >= capacity) throw Error("Source line exceeds TeX buffer")
    m.HEAPU8.set(bytes.subarray(start, stop), p)
    m.markBytes(p, n)
    positions.set(stream, line + 1)
    stream.position = end
    return n | (onLine?.(stream.path, line + 1) ? 0x40000000 : 0)
  }
  return {
    save() {
      return FS.streams.map((s) => {
        if (!s) return null
        const { fd, position, flags, path } = s
        const file = sources.get(path)
        const line = positions.get(s)
        if (file && line === undefined)
          throw Error("Untracked source stream " + path)
        return { s, fd, flags, path, ...(file ? { file, line } : { position }) }
      })
    },
    restore(streams) {
      FS.streams.length = 0
      for (const x of streams) {
        if (!x) continue
        const { s, fd, flags, file, path } = x
        let position = x.position
        if (file) {
          const next = sources.get(path)
          const line = move(file, next, x.line)
          if (line !== x.line && !m._host_move(fd, line - x.line))
            throw Error("Source is no longer on TeX's input stack")
          positions.set(s, line)
          position = next.starts[line]
        }
        // close() nulls the descriptor on the retained stream object.
        Object.assign(s, { fd, flags, position })
        FS.streams[fd] = s
      }
    },
  }
}
