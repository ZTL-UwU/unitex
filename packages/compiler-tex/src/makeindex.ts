import { programOutput } from "./limits.ts"

// WASI's own numbers.
const errors = { badFile: 8, noEntry: 44, notSeekable: 70 }

class Exit extends Error {}

interface OpenFile {
  name: string
  position: number
}

/**
 * Runs MakeIndex on files in memory. It gets only the few calls it was linked
 * with, so there is no clock, no network, and nothing outside `files`.
 */
export async function runMakeindex(
  module: WebAssembly.Module,
  input: ReadonlyMap<string, Uint8Array>,
  args: readonly string[]
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, { data: Uint8Array; size: number }>()
  for (const [name, data] of input) files.set(name, { data, size: data.length })
  const open: (OpenFile | null | undefined)[] = [null, null, null, null]
  let left = programOutput
  const view = () => new DataView(memory.buffer)
  const put = (at: number, value: number) =>
    view().setUint32(at >>> 0, value, true)
  const words = ["makeindex", ...args].map((word) =>
    new TextEncoder().encode(`${word}\0`)
  )

  /** Calls `move` with each buffer of a list, until one is not used up. */
  const each = (
    list: number,
    count: number,
    result: number,
    move: (part: Uint8Array) => number
  ) => {
    let total = 0
    for (let i = 0; i < count; i++) {
      const start = view().getUint32(list + 8 * i, true)
      const length = view().getUint32(list + 8 * i + 4, true)
      const done = move(new Uint8Array(memory.buffer, start, length))
      total += done
      if (done < length) break
    }
    put(result, total)
    return 0
  }
  const imports = {
    args_sizes_get(count: number, size: number) {
      put(count, words.length)
      put(
        size,
        words.reduce((sum, { length }) => sum + length, 0)
      )
      return 0
    },
    args_get(pointers: number, at: number) {
      for (const [i, word] of words.entries()) {
        put(pointers + 4 * i, at)
        new Uint8Array(memory.buffer).set(word, at)
        at += word.length
      }
      return 0
    },
    environ_sizes_get(count: number, size: number) {
      put(count, 0)
      put(size, 0)
      return 0
    },
    environ_get: () => 0,
    fd_prestat_get(fd: number, at: number) {
      if (fd !== 3) return errors.badFile
      put(at, 0)
      put(at + 4, 1)
      return 0
    },
    fd_prestat_dir_name(_fd: number, at: number) {
      view().setUint8(at, 47) // "/"
      return 0
    },
    fd_fdstat_get(fd: number, at: number) {
      if (open[fd] === undefined) return errors.badFile
      new Uint8Array(memory.buffer, at, 24).fill(0)
      // A device, the folder, or a file. All rights.
      view().setUint8(at, fd === 3 ? 3 : fd < 3 ? 2 : 4)
      view().setBigUint64(at + 8, 2n ** 64n - 1n, true)
      view().setBigUint64(at + 16, 2n ** 64n - 1n, true)
      return 0
    },
    fd_fdstat_set_flags: () => 0,
    path_filestat_get(
      _fd: number,
      _flags: number,
      at: number,
      length: number,
      to: number
    ) {
      const file = files.get(nameAt(at, length))
      if (!file) return errors.noEntry
      new Uint8Array(memory.buffer, to, 64).fill(0)
      view().setUint8(to + 16, 4)
      view().setBigUint64(to + 32, BigInt(file.size), true)
      return 0
    },
    path_open(
      _fd: number,
      _lookup: number,
      at: number,
      length: number,
      how: number,
      _rights: bigint,
      _inherited: bigint,
      _flags: number,
      to: number
    ) {
      const name = nameAt(at, length)
      const [creates, empties] = [how & 1, how & 8]
      if (!files.has(name) && !creates) return errors.noEntry
      if (!files.has(name) || empties)
        files.set(name, { data: new Uint8Array(1024), size: 0 })
      put(to, open.push({ name, position: 0 }) - 1)
      return 0
    },
    fd_close(fd: number) {
      open[fd] = undefined
      return 0
    },
    fd_read(fd: number, list: number, count: number, result: number) {
      const stream = open[fd]
      return each(list, count, result, (part) => {
        if (!stream) return 0
        const { data, size } = files.get(stream.name)!
        const from = data.subarray(
          Math.min(stream.position, size),
          Math.min(stream.position + part.length, size)
        )
        part.set(from)
        stream.position += from.length
        return from.length
      })
    },
    fd_write(fd: number, list: number, count: number, result: number) {
      const stream = open[fd]
      return each(list, count, result, (part) => {
        left -= part.length
        if (left < 0) throw new RangeError("output")
        if (!stream) return part.length
        const file = files.get(stream.name)!
        const end = stream.position + part.length
        if (end > file.data.length) {
          const data = new Uint8Array(2 * end)
          data.set(file.data.subarray(0, file.size))
          file.data = data
        }
        file.data.set(part, stream.position)
        file.size = Math.max(file.size, end)
        stream.position = end
        return part.length
      })
    },
    fd_seek(fd: number, offset: bigint, whence: number, at: number) {
      const stream = open[fd]
      if (!stream) return errors.notSeekable
      const base = [0, stream.position, files.get(stream.name)!.size][whence]!
      stream.position = Math.max(0, base + Number(offset))
      view().setBigUint64(at, BigInt(stream.position), true)
      return 0
    },
    proc_exit() {
      throw new Exit()
    },
  }
  const nameAt = (at: number, length: number) =>
    new TextDecoder()
      .decode(new Uint8Array(memory.buffer, at, length))
      .replace(/^(?:\.?\/)+/, "")

  const { exports } = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: imports,
  })
  const memory = exports.memory as WebAssembly.Memory
  try {
    ;(exports._start as () => void)()
  } catch (error) {
    if (!(error instanceof Exit)) throw error
  }
  return new Map(
    Array.from(files, ([name, { data, size }]) => [name, data.slice(0, size)])
  )
}
