import { writtenBytes } from "./limits.ts"

interface DeviceFs {
  makedev(major: number, minor: number): number
  registerDevice(device: number, operations: object): void
  mkdev(path: string, mode: number, device: number): void
}

/**
 * The PDF of a run. The engine adds to its end, and only goes back to put in the
 * length of a stream, which it does in the command that wrote the stream. All
 * checkpoints that are kept are on one line. So going back to one means cutting
 * the file there, and a checkpoint only has to know its length. A run beside that
 * line needs `takeNew`. As an ordinary file, each PDF would take the place of
 * checkpoints.
 */
export class PdfFile {
  #data = new Uint8Array(2 ** 16)
  length = 0

  /** `onFull` ends the run. */
  constructor(fs: DeviceFs, path: string, onFull: () => never) {
    const device = fs.makedev(80, 0)
    fs.registerDevice(device, {
      open: () => (this.length = 0),
      close() {},
      llseek: (
        { position }: { position: number },
        offset: number,
        whence: number
      ) => [0, position, this.length][whence]! + offset,
      read: () => 0,
      write: (
        _: unknown,
        from: Uint8Array,
        at: number,
        length: number,
        position: number
      ) => {
        const end = position + length
        if (end > writtenBytes) onFull()
        if (end > this.#data.length) {
          const data = new Uint8Array(Math.ceil(end * 1.5))
          data.set(this.#data.subarray(0, this.length))
          this.#data = data
        }
        this.#data.set(from.subarray(at, at + length), position)
        this.length = Math.max(this.length, end)
        return length
      },
    })
    fs.mkdev(path, 0o666, device)
  }

  /** Starts another PDF. Returns what brings back the present one. */
  takeNew(): () => void {
    const [data, length] = [this.#data, this.length]
    this.#data = new Uint8Array(2 ** 16)
    this.length = 0
    return () => {
      this.#data = data
      this.length = length
    }
  }

  /** Null if there is none, as after a fatal error. */
  read(): Uint8Array<ArrayBuffer> | null {
    const data = this.#data.slice(0, this.length)
    const isPdf = String.fromCharCode(...data.subarray(0, 5)) === "%PDF-"
    const end = String.fromCharCode(...data.subarray(-32))
    return isPdf && end.includes("%%EOF") ? data : null
  }
}
