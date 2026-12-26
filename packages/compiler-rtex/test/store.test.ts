import { describe, expect, test } from "vitest"

import { fileBytes, writtenFiles } from "../src/limits.ts"
import { memoryFile, Scratch } from "../src/scratch.ts"
import { openFolder, removeLeftovers } from "../src/storage.ts"
import {
  StorageFull,
  Store,
  type FileNode,
  type LowerLayer,
  type Node,
} from "../src/store.ts"
import { applyChanges, changesFor } from "../src/sync.ts"

const KB = 1024
const bytes = (text: string) => new TextEncoder().encode(text)
const textOf = (data: Uint8Array | null) =>
  data && new TextDecoder().decode(data)
const filled = (size: number, value = 1) => new Uint8Array(size).fill(value)
const makeStore = (space: number, budget: number, lower?: LowerLayer) =>
  new Store(new Scratch(memoryFile(), space).spill, lower ?? null, budget)
/** What the store has of its files in memory. */
const held = (store: Store) =>
  [...store.files("/")].reduce(
    (sum, [, { content }]) => sum + (content.data?.length ?? 0),
    0
  )
/** Someone who has these files open. */
class Reader {
  readonly nodes = new Set<Node>()
  openNodes = () => this.nodes
}

describe("space", () => {
  test("a write without space leaves nothing behind", () => {
    const store = makeStore(64 * KB, 16 * KB)
    let refused = 0
    for (let i = 0; i < 100; i++) {
      const file = store.put(`/${i}`, new Uint8Array(0))
      try {
        store.writeAt(file, 0, filled(16 * KB))
      } catch (error) {
        expect(error).toBeInstanceOf(StorageFull)
        expect(file.size).toBe(0)
        refused++
      }
    }
    expect(refused).toBeGreaterThan(80)
    expect(held(store)).toBeLessThanOrEqual(64 * KB)
    // The others are as they were.
    expect(store.read("/0")).toEqual(filled(16 * KB))
  })

  test("a whole file without space leaves the old one", () => {
    const store = makeStore(0, 4 * KB)
    const file = store.put("/a", filled(12 * KB))
    store.put("/b", filled(1 * KB))
    expect(() => store.put("/b", filled(8 * KB))).toThrow(StorageFull)
    expect(() => store.put("/c", filled(8 * KB))).toThrow(StorageFull)
    expect(store.read("/b")).toEqual(filled(1 * KB))
    expect(store.find("/c")).toBeNull()
    expect(store.bytes(file)).toEqual(filled(12 * KB))
  })

  test("what is deleted is given back while an engine works", () => {
    const store = makeStore(64 * KB, 16 * KB)
    const buffers: ArrayBufferLike[] = []
    for (let i = 0; i < 100; i++) {
      const file = store.put("/a", new Uint8Array(0))
      store.writeAt(file, 0, filled(16 * KB))
      buffers.push(file.content.data!.buffer)
      store.removePath("/a")
    }
    const left = buffers.reduce((sum, { byteLength }) => sum + byteLength, 0)
    expect(left).toBeLessThanOrEqual(64 * KB)
  })

  test("in the file for what is not in memory is used again", () => {
    const { spill } = new Scratch(memoryFile(), 12 * KB)
    const other = spill(filled(4 * KB, 9))
    for (let i = 0; i < 20; i++) {
      const [a, b] = [spill(filled(3000, i)), spill(filled(100, i))]
      expect(a(0, 3000)).toEqual(filled(3000, i))
      a.free!()
      b.free!()
      const both = spill(filled(8 * KB, i))
      expect(both(0, 8 * KB)).toEqual(filled(8 * KB, i))
      both.free!()
    }
    expect(other(0, 4 * KB)).toEqual(filled(4 * KB, 9))
  })

  test("a single file has a limit", () => {
    const store = makeStore(KB, KB)
    const file = store.put("/a", bytes("a"))
    expect(() => store.writeAt(file, fileBytes, bytes("b"))).toThrow(
      StorageFull
    )
    expect(() => store.truncate(file, fileBytes + 1)).toThrow(StorageFull)
    expect(textOf(store.read("/a"))).toBe("a")
  })

  test("the number of files has a limit", () => {
    const store = makeStore(KB, KB)
    store.makeFolder("/a")
    for (let i = 1; i < writtenFiles; i++)
      store.put(`/a/${i}`, new Uint8Array())
    expect(() => store.put("/b", new Uint8Array())).toThrow(StorageFull)
    expect(() => store.makeFolder("/c")).toThrow(StorageFull)
    store.removePath("/a/1")
    store.put("/b", new Uint8Array())
  })
})

describe("files", () => {
  test("that were deleted can be read by whoever has them open", () => {
    const store = makeStore(64 * KB, 16 * KB)
    const reader = new Reader()
    store.addOpener(reader)
    const file = store.put("/a", bytes("hello"))
    reader.nodes.add(file)
    store.removePath("/a")
    store.sweep()
    // Others need the memory.
    store.put("/b", filled(16 * KB))
    const to = new Uint8Array(10)
    expect(store.readAt(file, 0, to)).toBe(5)
    expect(textOf(to.subarray(0, 5))).toBe("hello")
    store.collect([])
    store.writeAt(file, 5, bytes("!"))
    expect(textOf(store.bytes(file))).toBe("hello!")
    reader.nodes.delete(file)
    store.sweep()
    expect(file.content.data).toBeNull()
  })

  test("are read as they are after a write", () => {
    const store = makeStore(2 ** 23, 16 * KB)
    const file = store.put("/a", filled(2 ** 21))
    const evict = () => store.put("/b", filled(16 * KB))
    const read = () => {
      const to = new Uint8Array(1)
      store.readAt(file, 5, to)
      return to[0]
    }
    evict()
    expect(read()).toBe(1)
    store.writeAt(file, 5, filled(1, 2))
    evict()
    expect(file.content.data).toBeNull()
    expect(read()).toBe(2)
  })

  test("keep the bytes that a snapshot has", () => {
    const store = makeStore(64 * KB, 16 * KB)
    const change: ((file: FileNode) => void)[] = [
      (file) => store.truncate(file, 2),
      (file) => store.truncate(file, 0),
      (file) => store.writeAt(file, 1, bytes("X")),
      (file) => store.set(file, bytes("new")),
    ]
    for (const work of change) {
      const file = store.put("/a", bytes("hello"))
      const { content } = file
      content.fixed = 5
      work(file)
      store.writeAt(file, 0, bytes("abcdefgh"))
      store.sweep()
      expect(textOf(store.bytesOf(content).subarray(0, 5))).toBe("hello")
      store.removePath("/a")
    }
  })

  test("of TeX Live stay deleted, and other names are not remembered", () => {
    const read = () => bytes("text")
    const store = makeStore(64 * KB, 16 * KB, {
      find: (path) =>
        path === "/t" ? "folder" : path === "/t/a" ? { size: 4, read } : null,
      list: (path) => (path === "/t" ? ["a"] : ["t"]),
    })
    const folder = store.makeFolder("/t")
    for (let i = 0; i < 10; i++) {
      store.put(`/t/${i}`, bytes("x"))
      store.removePath(`/t/${i}`)
    }
    store.removePath("/t/a")
    expect(store.read("/t/a")).toBeNull()
    expect(store.names(folder)).toEqual([])
    expect([...folder.gone]).toEqual(["a"])
  })

  test("with two names go to the other worker with both", () => {
    const [here, there] = [makeStore(KB, KB), makeStore(KB, KB)]
    const [known, theirs] = [new Map(), new Map()]
    const exchange = () => applyChanges(theirs, there, changesFor(known, here))
    const file = here.put("/w/a", bytes("old"))
    here.link(file, "/w/b")
    exchange()
    // One gets a new text, and the other name keeps the old one.
    here.removePath("/w/a")
    here.put("/w/a", bytes("new"))
    exchange()
    expect(textOf(there.read("/w/a"))).toBe("new")
    expect(textOf(there.read("/w/b"))).toBe("old")
  })
})

test("clearing up leaves the files of open sessions", async () => {
  const root = await navigator.storage.getDirectory()
  const open = (await openFolder())!
  const [top, name] = open.path.split("/") as [string, string]
  const parent = await root.getDirectoryHandle(top)
  await parent.getDirectoryHandle("left-behind", { create: true })
  const names = async () => {
    const all: string[] = []
    for await (const key of parent.keys()) all.push(key)
    return all
  }
  await removeLeftovers()
  expect(await names()).toContain(name)
  expect(await names()).not.toContain("left-behind")
  await open.remove()
  expect(await names()).not.toContain(name)
})
