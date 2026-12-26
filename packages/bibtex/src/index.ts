/** Runs ../assets/bibtex.wasm. Its main.rs says how files go in and out. */

export type BibtexFiles = Map<string, Uint8Array>

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Thrown to leave `_start`, which has no other way to stop. */
class Exit {}

/** The first file is the `.aux`. Returns the `.bbl` and the `.blg`. */
export async function runBibtex(
  module: WebAssembly.Module,
  files: BibtexFiles,
  maxOutput = Infinity
): Promise<BibtexFiles> {
  const input = pack(files)
  const output: Uint8Array[] = []
  let errors = ""
  let read = 0
  const view = () => new DataView(memory.buffer)

  /** Calls `move` with each buffer of a WASI list until it moves nothing. */
  function each(
    list: number,
    count: number,
    result: number,
    move: (buffer: Uint8Array) => number
  ) {
    let total = 0
    for (let i = 0; i < count; i++) {
      const start = view().getUint32(list + i * 8, true)
      const length = view().getUint32(list + i * 8 + 4, true)
      total += move(new Uint8Array(memory.buffer, start, length))
    }
    view().setUint32(result, total, true)
    return 0
  }

  const { exports } = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: {
      fd_read: (_: number, list: number, count: number, result: number) =>
        each(list, count, result, (buffer) => {
          const part = input.subarray(read, read + buffer.length)
          buffer.set(part)
          read += part.length
          return part.length
        }),
      fd_write: (file: number, list: number, count: number, result: number) =>
        each(list, count, result, (buffer) => {
          maxOutput -= buffer.length
          if (maxOutput < 0) throw new RangeError("output")
          if (file === 1) output.push(buffer.slice())
          else errors += decoder.decode(buffer)
          return buffer.length
        }),
      environ_sizes_get(count: number, size: number) {
        view().setUint32(count, 0, true)
        view().setUint32(size, 0, true)
        return 0
      },
      environ_get: () => 0,
      clock_time_get(_: number, _precision: bigint, result: number) {
        view().setBigUint64(result, BigInt(Date.now()) * 1_000_000n, true)
        return 0
      },
      random_get(start: number, length: number) {
        crypto.getRandomValues(new Uint8Array(memory.buffer, start, length))
        return 0
      },
      proc_exit() {
        throw new Exit()
      },
    },
  })
  const memory = exports.memory as WebAssembly.Memory
  try {
    ;(exports._start as () => void)()
  } catch (error) {
    if (error instanceof RangeError) throw error
    if (!(error instanceof Exit)) {
      throw new Error(`BibTeX crashed: ${errors || String(error)}`, {
        cause: error,
      })
    }
  }
  return unpack(join(output))
}

function pack(files: BibtexFiles): Uint8Array {
  const parts: Uint8Array[] = []
  for (const [name, data] of files) {
    for (const part of [encoder.encode(name), data]) {
      const length = new Uint8Array(4)
      new DataView(length.buffer).setUint32(0, part.length, true)
      parts.push(length, part)
    }
  }
  return join(parts)
}

function unpack(bytes: Uint8Array): BibtexFiles {
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const files: BibtexFiles = new Map()
  let at = 0
  const take = () => {
    const start = at + 4
    at = start + view.getUint32(at, true)
    return bytes.subarray(start, at)
  }
  while (at < bytes.length) files.set(decoder.decode(take()), take())
  return files
}

function join(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}
