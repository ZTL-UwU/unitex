import { beforeEach, describe, expect, test } from "vitest"

import { memoryFile, Scratch } from "../src/scratch.ts"
import { Store, type LowerLayer } from "../src/store.ts"
import { wasi } from "../src/wasi.ts"

// WASI's own numbers.
const ok = 0
const badFile = 8
const exists = 20
const badAddress = 21
const invalid = 28
const isFolder = 31
const noEntry = 44
const noSpace = 51
const notFolder = 54
const notEmpty = 55
const notSeekable = 70

const lower: LowerLayer = {
  find(path) {
    if (path === "/t" || path === "/t/d") return "folder"
    const read = (from: number, to: number) =>
      new TextEncoder().encode("lower").slice(from, to)
    return /^\/t\/(a|d\/x)$/.test(path) ? { size: 5, read } : null
  },
  list: (path) => ({ "/": ["t"], "/t": ["a", "d"], "/t/d": ["x"] })[path] ?? [],
}

/** What a program sees: numbers in its memory. */
class Program {
  readonly store = new Store(new Scratch(memoryFile(), 2 ** 16).spill, lower)
  readonly memory = new WebAssembly.Memory({ initial: 1 })
  printed = ""
  readonly #calls: Record<string, (...input: never[]) => number>

  constructor() {
    const system = wasi({
      store: this.store,
      args: ["core", "one"],
      env: { A: "b" },
      print: (text) => void (this.printed += text),
      sleep() {},
    })
    system.use(this.memory)
    this.#calls = system.imports
  }

  call(name: string, ...input: (number | bigint)[]): number {
    return this.#calls[name]!(...(input as never[]))
  }
  /** Puts a text there. Gives its place and length, as calls want them. */
  text(text: string, at = 1000): [number, number] {
    const data = new TextEncoder().encode(text)
    new Uint8Array(this.memory.buffer).set(data, at)
    return [at, data.length]
  }
  number = (at: number) => new DataView(this.memory.buffer).getUint32(at, true)

  /** The number of the file, or minus the error. */
  open(path: string, how = 0, flags = 0, from = 3): number {
    const error = this.call(
      "path_open",
      from,
      0,
      ...this.text(path),
      how,
      0n,
      0n,
      flags,
      500
    )
    return error ? -error : this.number(500)
  }
  #part(at: number, length: number) {
    const data = new DataView(this.memory.buffer)
    data.setUint32(600, at, true)
    data.setUint32(604, length, true)
    return [600, 1] as const
  }
  write(file: number, text: string): number {
    return this.call("fd_write", file, ...this.#part(...this.text(text)), 608)
  }
  /** The text, or the error. */
  read(file: number, length = 10): string | number {
    const part = this.#part(2000, length)
    const error = this.call("fd_read", file, ...part, 608)
    if (error) return error
    const data = new Uint8Array(this.memory.buffer, 2000, this.number(608))
    return new TextDecoder().decode(data)
  }
  seek = (file: number, offset: bigint, whence = 0) =>
    this.call("fd_seek", file, offset, whence, 700)
  on(name: string, path: string): number {
    return this.call(name, 3, ...this.text(path))
  }
  rename(from: string, to: string): number {
    const [a, b] = [this.text(from), this.text(to, 1500)]
    return this.call("path_rename", 3, ...a, 3, ...b)
  }
}
const creates = 1
const appends = 1

let program: Program
beforeEach(() => void (program = new Program()))

describe("the core's files", () => {
  test("are written and read", () => {
    const file = program.open("a", creates)
    expect(program.write(file, "hello")).toBe(ok)
    expect(program.read(file)).toBe("")
    expect(program.seek(file, 1n)).toBe(ok)
    expect(program.read(file, 3)).toBe("ell")
    expect(program.seek(file, -1n, 1)).toBe(ok)
    expect(program.read(file)).toBe("lo")
    expect(program.seek(file, 100n)).toBe(ok)
    expect(program.read(file)).toBe("")
    const other = program.open("/a", 0, appends)
    expect(program.write(other, "!")).toBe(ok)
    expect(new TextDecoder().decode(program.store.read("/a")!)).toBe("hello!")
    expect(program.open("/t/a")).toBeGreaterThan(3)
    expect(program.read(program.open("/t/a"))).toBe("lower")
  })

  test("have the size and kind that the store says", () => {
    const stat = (path: string) => {
      const error = program.call(
        "path_filestat_get",
        3,
        0,
        ...program.text(path),
        800
      )
      const kind = new Uint8Array(program.memory.buffer)[816]
      return error || [kind, program.number(832)]
    }
    expect(stat("/t/a")).toEqual([4, 5])
    expect(stat("/t/d")).toEqual([3, 0])
    expect(stat("/t/no")).toBe(noEntry)
  })

  test("stay there for whoever has them open", () => {
    const file = program.open("a", creates)
    program.write(file, "hello")
    expect(program.rename("a", "b")).toBe(ok)
    expect(program.on("path_unlink_file", "b")).toBe(ok)
    expect(program.open("b")).toBe(-noEntry)
    program.seek(file, 0n)
    expect(program.read(file)).toBe("hello")
    expect(program.write(file, "!")).toBe(ok)
    expect(program.call("fd_close", file)).toBe(ok)
    expect(program.read(file)).toBe(badFile)
  })

  test("in a folder can be named from there", () => {
    expect(program.on("path_create_directory", "f")).toBe(ok)
    const folder = program.open("f", 2)
    const file = program.open("a", creates, 0, folder)
    program.write(file, "in f")
    expect(new TextDecoder().decode(program.store.read("/f/a")!)).toBe("in f")
    expect(program.open("b", creates, 0, file)).toBe(-notFolder)
  })

  test("are listed, also in parts", () => {
    const folder = program.open("t", 2)
    const list = (cookie: bigint, length: number) => {
      const error = program.call(
        "fd_readdir",
        folder,
        3000,
        length,
        cookie,
        700
      )
      expect(error).toBe(ok)
      const used = program.number(700)
      const names: string[] = []
      for (let at = 3000; at + 24 <= 3000 + used;) {
        const size = program.number(at + 16)
        if (at + 24 + size > 3000 + used) break
        const name = new Uint8Array(program.memory.buffer, at + 24, size)
        names.push(new TextDecoder().decode(name))
        at += 24 + size
      }
      return names
    }
    expect(list(0n, 1000)).toEqual([".", "..", "a", "d"])
    expect(list(0n, 60)).toEqual([".", ".."])
    expect(list(2n, 60)).toEqual(["a", "d"])
  })
})

describe("mistakes are answered", () => {
  test("for a file that is not open", () => {
    expect(program.read(99)).toBe(badFile)
    expect(program.write(99, "x")).toBe(badFile)
    expect(program.printed).toBe("")
    expect(program.seek(99, 0n)).toBe(badFile)
    for (const name of [
      "fd_filestat_get",
      "fd_fdstat_get",
      "fd_prestat_get",
      "fd_prestat_dir_name",
      "fd_close",
    ]) {
      expect(program.call(name, 99, 700), name).toBe(badFile)
    }
    expect(program.call("fd_filestat_set_size", 99, 0n)).toBe(badFile)
    expect(program.open("a", creates, 0, 99)).toBe(-badFile)
  })

  test("for the console, which is no file", () => {
    expect(program.write(2, "hello")).toBe(ok)
    expect(program.printed).toBe("hello")
    expect(program.read(0)).toBe("")
    expect(program.seek(1, 0n)).toBe(notSeekable)
    expect(program.call("fd_filestat_get", 1, 700)).toBe(ok)
  })

  test("for an address outside of the memory", () => {
    const file = program.open("/t/a")
    const end = program.memory.buffer.byteLength
    for (const at of [-16, end - 4, end + 1]) {
      expect(program.call("fd_read", file, at, 1, 608), String(at)).toBe(
        badAddress
      )
      expect(program.call("fd_filestat_get", file, at), String(at)).toBe(
        badAddress
      )
      expect(program.call("random_get", at, 100), String(at)).toBe(badAddress)
    }
    const from = [3, 0, -256, 99, 0, 0n, 0n, 0, 500]
    expect(program.call("path_open", ...from)).toBe(badAddress)
    expect(program.call("fd_tell", file, end)).toBe(badAddress)
    // A failed call has not moved the position.
    expect(program.call("fd_seek", file, 3n, 0, end)).toBe(badAddress)
    expect(program.read(file)).toBe("lower")
  })

  test("for places that make no sense", () => {
    const file = program.open("/t/a")
    expect(program.seek(file, 0n, 7)).toBe(invalid)
    expect(program.seek(file, -1n)).toBe(invalid)
    expect(program.read(file)).toBe("lower")
    expect(program.call("fd_filestat_set_size", file, 2n ** 40n)).toBe(noSpace)
    expect(program.open("/t/a/b")).toBe(-noEntry)
    expect(program.open("/no/b", creates)).toBe(-noEntry)
    expect(program.open("/t/a", creates | 4)).toBe(-exists)
    expect(program.open("/t/a", 2)).toBe(-notFolder)
    expect(program.write(program.open("/t", 2), "x")).toBe(isFolder)
  })

  test("for names that are taken", () => {
    program.on("path_create_directory", "f")
    program.open("a", creates)
    expect(program.on("path_create_directory", "f")).toBe(exists)
    // Nobody has looked into this one yet.
    expect(program.rename("f", "/t/d")).toBe(notEmpty)
    expect(program.rename("f", "f/g")).toBe(invalid)
    expect(program.rename("f", "a")).toBe(notFolder)
    expect(program.rename("a", "f")).toBe(isFolder)
    expect(program.on("path_remove_directory", "/t/d")).toBe(notEmpty)
    expect(program.on("path_unlink_file", "f")).toBe(isFolder)
    expect(program.on("path_remove_directory", "f")).toBe(ok)
  })
})
