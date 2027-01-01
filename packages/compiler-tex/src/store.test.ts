import { FsTracker } from "./fs-tracker.ts"
import { describe, expect, test, vi } from "vitest"
import { CheckpointStore } from "./store.ts"
import type {
  EmscriptenFS,
  EmscriptenNode,
  EmscriptenStream,
  EngineBindings,
  HostSavedState,
  LiveEngineApi,
  LiveModule,
  SourceVersion,
} from "./types.ts"

const BLOCK = 256
const FLAG_START = 4
const FLAG_END = 16 // Flag reservation covering up to 768 KiB fake heaps (bytes 1024..4095)

// These fixtures use ASCII and LF. The mock streams never move between lines.
function makeSource(text: string): SourceVersion {
  const starts = Array.from(text.matchAll(/^/gm), (match) => match.index)
  if (starts.at(-1) !== text.length) starts.push(text.length)
  return { bytes: new TextEncoder().encode(text), starts }
}

function moveSource(old: SourceVersion, next: SourceVersion, line: number) {
  const lines = (f: SourceVersion) =>
    new TextDecoder().decode(f.bytes).split("\n")
  const a = lines(old),
    b = lines(next)
  const samePrefix = a.slice(0, line).join("\n") === b.slice(0, line).join("\n")
  const sameTail = a.slice(line - 1).join("\n") === b.slice(line - 1).join("\n")
  if (!samePrefix && !sameTail) throw Error("mock buffered line changed")
  return line
}

interface FakeEngine {
  m: LiveModule
  api: LiveEngineApi
  bindings: EngineBindings
  sources: Map<string, SourceVersion>
  writeMem(offset: number, bytes: Uint8Array): void
  growMem(newSize: number): void
  setStack(sp: number): void
  setFailSave(fail: boolean): void
  setFailRestore(fail: boolean): void
  openSourceStream(path: string, line: number): EmscriptenStream
}

function createFakeEngine(initialBytes = 64 * 1024): FakeEngine {
  let heap = new Uint8Array(initialBytes)
  let sbrk = initialBytes
  let stack = 4096
  let nextNodeId = 1
  let failSave = false
  let failRestore = false
  const sources = new Map<string, SourceVersion>()
  const streamLines = new WeakMap<EmscriptenStream, number>()
  const generation = new Map<string, number>()

  const rootNode: EmscriptenNode = {
    id: nextNodeId++,
    name: "/",
    mode: 0o40755,
    parent: null as unknown as EmscriptenNode,
    contents: {},
  }
  rootNode.parent = rootNode

  const splitPath = (p: string) =>
    p.split("/").filter((part) => part.length > 0)

  const getPath = (node: EmscriptenNode): string => {
    const parts: string[] = []
    let cur = node
    while (cur !== rootNode) {
      parts.push(cur.name)
      cur = cur.parent
    }
    return "/" + parts.reverse().join("/")
  }

  const analyzePath = (path: string) => {
    const parts = splitPath(path)
    let cur = rootNode
    for (let i = 0; i < parts.length - 1; i++) {
      const table = cur.contents as Record<string, EmscriptenNode>
      const child = table[parts[i]!]
      if (!child) {
        return {
          exists: false,
          path,
          object: null as unknown as EmscriptenNode,
          parentExists: false,
          parentPath: "/" + parts.slice(0, -1).join("/"),
          parentObject: null as unknown as EmscriptenNode,
          name: parts.at(-1) ?? "",
        }
      }
      cur = child
    }
    const name = parts.at(-1) ?? ""
    if (parts.length === 0) {
      return {
        exists: true,
        path: "/",
        object: rootNode,
        parentExists: true,
        parentPath: "/",
        parentObject: rootNode,
        name: "/",
      }
    }
    const table = cur.contents as Record<string, EmscriptenNode>
    const obj = table[name]
    return {
      exists: obj !== undefined,
      path: "/" + parts.join("/"),
      object: obj!,
      parentExists: true,
      parentPath: "/" + parts.slice(0, -1).join("/"),
      parentObject: cur,
      name,
    }
  }

  const fs: EmscriptenFS = {
    streams: [],
    isFile: (mode) => (mode & 0o170000) === 0o100000,
    isDir: (mode) => (mode & 0o170000) === 0o040000,
    getPath,
    analyzePath,
    mkdir(path) {
      const info = analyzePath(path)
      if (info.exists) return info.object
      const node: EmscriptenNode = {
        id: nextNodeId++,
        name: info.name,
        mode: 0o40755,
        parent: info.parentObject,
        contents: {},
      }
      ;(info.parentObject.contents as Record<string, EmscriptenNode>)[
        info.name
      ] = node
      return node
    },
    mkdirTree(path) {
      const parts = splitPath(path)
      let cur = ""
      for (const part of parts) {
        cur += "/" + part
        if (!analyzePath(cur).exists) fs.mkdir(cur)
      }
    },
    rmdir(path) {
      const info = analyzePath(path)
      if (!info.exists) throw new Error("ENOENT " + path)
      delete (info.parentObject.contents as Record<string, EmscriptenNode>)[
        info.name
      ]
    },
    unlink(path) {
      const info = analyzePath(path)
      if (!info.exists) throw new Error("ENOENT " + path)
      delete (info.parentObject.contents as Record<string, EmscriptenNode>)[
        info.name
      ]
    },
    rename(oldPath, newPath) {
      const from = analyzePath(oldPath)
      const to = analyzePath(newPath)
      if (!from.exists) throw new Error("ENOENT " + oldPath)
      delete (from.parentObject.contents as Record<string, EmscriptenNode>)[
        from.name
      ]
      from.object.parent = to.parentObject
      from.object.name = to.name
      ;(to.parentObject.contents as Record<string, EmscriptenNode>)[to.name] =
        from.object
    },
    open(path, flags) {
      const info = analyzePath(path)
      let node = info.object
      const writable =
        typeof flags === "string"
          ? flags !== "r"
          : (flags & 3) !== 0 || (flags & 64) !== 0 || (flags & 512) !== 0
      if (!info.exists) {
        if (!writable) throw new Error("ENOENT " + path)
        node = {
          id: nextNodeId++,
          name: info.name,
          mode: 0o100644,
          parent: info.parentObject,
          contents: new Uint8Array(0),
          usedBytes: 0,
        }
        ;(info.parentObject.contents as Record<string, EmscriptenNode>)[
          info.name
        ] = node
      } else if (
        typeof flags === "string" ? flags.startsWith("w") : (flags & 512) !== 0
      ) {
        node.contents = new Uint8Array(0)
        node.usedBytes = 0
        generation.set(info.path, (generation.get(info.path) ?? 0) + 1)
      }
      const fd = fs.streams.length
      const stream: EmscriptenStream = {
        fd,
        flags: typeof flags === "number" ? flags : writable ? 1 : 0,
        path: info.path,
        position: 0,
        node,
      }
      fs.streams[fd] = stream
      return stream
    },
    close(stream) {
      if (stream.fd !== null) fs.streams[stream.fd] = null
      stream.fd = null
    },
    write(stream, buffer, offset, length, position) {
      const at = position ?? stream.position
      const old = (stream.node.contents as Uint8Array) ?? new Uint8Array(0)
      const needed = Math.max(stream.node.usedBytes ?? 0, at + length)
      const next = new Uint8Array(needed)
      next.set(old.subarray(0, stream.node.usedBytes ?? 0))
      next.set(buffer.subarray(offset, offset + length), at)
      stream.node.contents = next
      stream.node.usedBytes = needed
      stream.position = at + length
      return length
    },
    doTruncate(_stream, node, length) {
      const old = (node.contents as Uint8Array) ?? new Uint8Array(0)
      node.contents = old.slice(0, length)
      node.usedBytes = length
      return 0
    },
    readFile(path) {
      const info = analyzePath(path)
      if (!info.exists) throw new Error("ENOENT " + path)
      const buf = info.object.contents as Uint8Array
      return buf.slice(0, info.object.usedBytes ?? buf.length)
    },
    writeFile(path, data) {
      const bytes =
        typeof data === "string" ? new TextEncoder().encode(data) : data
      const s = fs.open(path, "w")
      fs.write(s, bytes, 0, bytes.length, 0)
      fs.close(s)
    },
    chdir() {},
  }

  fs.mkdir("/doc")

  const markBytes = (p: number, n: number) => {
    if (n <= 0) return
    const first = p >>> 8
    const last = (p + n - 1) >>> 8
    for (let b = first; b <= last; b++) {
      heap[1024 + b] = 1
    }
  }

  const m: LiveModule = {
    get HEAPU8() {
      return heap
    },
    set HEAPU8(v) {
      heap = v
    },
    FS: fs,
    ENV: {},
    stackSave: () => stack,
    stackRestore: (sp) => {
      stack = sp
    },
    markBytes,
    _sbrk: () => sbrk,
    _host_go_on: () => 0,
    _host_waits: () => 0,
    _host_move: () => 1,
    _host_arm: () => {},
    _malloc: () => 4096,
    _free: () => {},
    callMain: () => 0,
  }

  const bindings: EngineBindings = {
    attach: () => api,
    marks: (mod) => mod.HEAPU8.subarray(1024, 1024 + (mod.HEAPU8.length >>> 8)),
    source: (bytes) => makeSource(new TextDecoder().decode(bytes)),
    move: moveSource,
  }

  let pageState: HostSavedState["page"] = {
    missing: [],
    callbacks: [],
    links: [],
    destinations: [],
    unsupported: [],
  }

  const api: LiveEngineApi = {
    step: () => ({ reason: "page", reasons: ["page"] }),
    save() {
      if (failSave) throw new Error("Untracked source stream")
      return {
        stack,
        streams: fs.streams.map((s) => {
          if (!s) return null
          const file = sources.get(s.path)
          const line = streamLines.get(s)
          return {
            s,
            fd: s.fd!,
            flags: s.flags,
            path: s.path,
            ...(file ? { file, line: line ?? 0 } : { position: s.position }),
          }
        }),
        files: { generation: new Map(generation), writes: [] },
        page: pageState,
      }
    },
    restore(saved) {
      if (failRestore) throw new Error("Injected restore failure")
      stack = saved.stack
      fs.streams.length = 0
      for (const x of saved.streams) {
        if (!x) continue
        let position = x.position ?? 0
        if (x.file) {
          const next = sources.get(x.path)!
          const line = moveSource(x.file, next, x.line!)
          streamLines.set(x.s, line)
          position = next.starts[line]!
        }
        Object.assign(x.s, { fd: x.fd, flags: x.flags, position })
        fs.streams[x.fd] = x.s
      }
      generation.clear()
      for (const [k, v] of saved.files.generation) generation.set(k, v)
      pageState = saved.page
    },
  }

  return {
    m,
    api,
    bindings,
    sources,
    setFailSave: (f) => {
      failSave = f
    },
    setFailRestore: (f) => {
      failRestore = f
    },
    setStack: (sp) => {
      stack = sp
    },
    writeMem(offset, bytes) {
      heap.set(bytes, offset)
      markBytes(offset, bytes.length)
    },
    growMem(newSize) {
      const next = new Uint8Array(newSize)
      next.set(heap)
      heap = next
      sbrk = newSize
    },
    openSourceStream(path, line) {
      const s = fs.open(path, "r")
      streamLines.set(s, line)
      return s
    },
  }
}

function maskFlagRegion(mem: Uint8Array): Uint8Array {
  const copy = mem.slice()
  copy.fill(0, FLAG_START * BLOCK, FLAG_END * BLOCK)
  return copy
}

describe("CheckpointStore", () => {
  test("exact forward, backward, cross-branch, post-growth and post-unsaved-write restores match full oracle", () => {
    const eng = createFakeEngine(32 * 1024)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        budgetBytes: 8 * 1024 * 1024,
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )

    const oracle = new Map<
      number,
      { mem: Uint8Array; stack: number; aux: string | null }
    >()
    let seed = 42
    const rand = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed % n
    }

    const mutate = (step: number) => {
      // Mutate low memory + active heap blocks
      const payload = new Uint8Array(512)
      for (let i = 0; i < payload.length; i++)
        payload[i] = (step * 31 + i) & 255
      eng.writeMem(0, payload.subarray(0, 128))
      for (let k = 0; k < 5; k++) {
        const minOff = FLAG_END * BLOCK
        const maxOff = eng.m.HEAPU8.length - 512
        const off = minOff + rand(Math.floor((maxOff - minOff) / 4)) * 4
        eng.writeMem(off, payload)
      }
      eng.setStack(4096 + step * 16)
      if (step % 3 === 0) {
        eng.m.FS.writeFile("/doc/test.aux", `step-${step}`)
      }
    }

    // Root base
    mutate(0)
    const root = store.save({ kind: "base", pageNumber: 1, costMs: 10 })
    expect(root.saved).toBe(true)
    oracle.set(root.id!, {
      mem: maskFlagRegion(eng.m.HEAPU8),
      stack: eng.m.stackSave(),
      aux: new TextDecoder().decode(eng.m.FS.readFile("/doc/test.aux")),
    })

    // Build branch 1 with heap growth midway
    const ids: number[] = [root.id!]
    for (let i = 1; i <= 10; i++) {
      if (i === 5) eng.growMem(64 * 1024)
      mutate(i)
      const res = store.save({ kind: "page", pageNumber: i + 1, costMs: 20 })
      expect(res.saved).toBe(true)
      ids.push(res.id!)
      oracle.set(res.id!, {
        mem: maskFlagRegion(eng.m.HEAPU8),
        stack: eng.m.stackSave(),
        aux: new TextDecoder().decode(eng.m.FS.readFile("/doc/test.aux")),
      })
    }

    // Branch 2 from checkpoint 3 (before growth -> memory above 32 KB must be zeroed!)
    store.restore(ids[3]!)
    expect(eng.m.HEAPU8.subarray(32 * 1024).every((b) => b === 0)).toBe(true)
    for (let i = 11; i <= 16; i++) {
      mutate(i)
      const res = store.save({ kind: "page", pageNumber: i, costMs: 25 })
      expect(res.saved).toBe(true)
      ids.push(res.id!)
      oracle.set(res.id!, {
        mem: maskFlagRegion(eng.m.HEAPU8),
        stack: eng.m.stackSave(),
        aux: new TextDecoder().decode(eng.m.FS.readFile("/doc/test.aux")),
      })
    }

    // Random jumps across both branches, including unsaved dirty writes before restore
    for (let j = 0; j < 40; j++) {
      // Dirty memory without saving!
      mutate(100 + j)
      const targetId = ids[rand(ids.length)]!
      store.restore(targetId)
      const expected = oracle.get(targetId)!
      const actual = maskFlagRegion(eng.m.HEAPU8)
      // Bytes within expected image match identically
      expect(actual.subarray(0, expected.mem.length)).toEqual(expected.mem)
      // Bytes above a shorter image are all zero
      for (let k = expected.mem.length; k < actual.length; k++) {
        expect(actual[k]).toBe(0)
      }
      expect(eng.m.stackSave()).toBe(expected.stack)
      expect(new TextDecoder().decode(eng.m.FS.readFile("/doc/test.aux"))).toBe(
        expected.aux
      )
    }

    store.dispose()
  })

  test("restores a pre-existing file across deletion and rewinds added sources", () => {
    const eng = createFakeEngine(32 * 1024)
    const fs = eng.m.FS
    const path = "/doc/previous.aux"
    fs.writeFile(path, "original")
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )
    const base = store.save({ kind: "base", pageNumber: 1 }).id!
    fs.unlink(path)
    const deleted = store.save({ kind: "page", pageNumber: 2 }).id!
    const source = "/doc/added.tex"
    store.restore(base, { sources: new Map([[source, makeSource("added")]]) })
    expect(new TextDecoder().decode(fs.readFile(path))).toBe("original")
    expect(fs.analyzePath(source).exists).toBe(true)
    store.restore(deleted)
    expect(fs.analyzePath(path).exists).toBe(false)
    expect(fs.analyzePath(source).exists).toBe(false)
    expect(eng.sources.has(source)).toBe(false)
    store.restore(base)
    expect(new TextDecoder().decode(fs.readFile(path))).toBe("original")
    store.dispose()
  })

  test("a preloaded byte input rewritten by TeX rolls back with the outputs", () => {
    const eng = createFakeEngine(32 * 1024)
    const fs = eng.m.FS
    const path = "/doc/main.aux"
    fs.writeFile(path, "start")
    eng.sources.set(path, {
      byteInput: true,
      bytes: new TextEncoder().encode("start"),
      starts: [],
    })
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const base = store.save({ kind: "base", pageNumber: 0 }).id!
    const stream = fs.open(path, "w")
    fs.write(stream, new TextEncoder().encode("other"), 0, 5, 0)
    fs.close(stream)
    const later = store.save({ kind: "page", pageNumber: 1 }).id!
    store.restore(base)
    expect(new TextDecoder().decode(fs.readFile(path))).toBe("start")
    store.restore(later)
    expect(new TextDecoder().decode(fs.readFile(path))).toBe("other")
    store.dispose()
  })

  test("puts byte inputs back that came after a checkpoint or were rewritten", () => {
    const eng = createFakeEngine(32 * 1024)
    const fs = eng.m.FS
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const write = (path: string, text: string) => {
      const stream = fs.open(path, "w")
      fs.write(stream, new TextEncoder().encode(text), 0, text.length, 0)
      fs.close(stream)
    }
    const read = (path: string) => new TextDecoder().decode(fs.readFile(path))
    const input = (text: string) => ({
      byteInput: true,
      bytes: new TextEncoder().encode(text),
      starts: [],
    })
    const [aux, toc] = ["/doc/main.aux", "/doc/main.toc"]
    const base = store.save({ kind: "base", pageNumber: 0 }).id!
    write(toc, "half")
    const later = store.save({ kind: "page", pageNumber: 1 }).id!
    write(aux, "first")
    write(toc, "whole")
    const sources = new Map([
      [aux, input("last run")],
      [toc, input("last toc")],
    ])
    const keeps = (path: string) => path === toc
    for (let i = 0; i < 2; i++) {
      store.restore(later, { sources, keeps })
      expect([aux, toc].map(read)).toEqual(["last run", "half"])
      write(aux, "changed")
      store.restore(base, { sources, keeps: () => false })
      expect([aux, toc].map(read)).toEqual(["last run", "last toc"])
    }
    store.dispose()
  })

  test("shares a new byte input until a run writes to it", () => {
    const eng = createFakeEngine(32 * 1024)
    const fs = eng.m.FS
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const path = "/doc/images/photo.png"
    const base = store.save({ kind: "base", pageNumber: 0 }).id!
    const input = (text: string) => ({
      byteInput: true,
      bytes: new TextEncoder().encode(text),
      starts: [],
    })
    const [one, two] = [input("one"), input("two")]
    const restore = (file: SourceVersion) =>
      store.restore(base, {
        sources: new Map([[path, file]]),
        keeps: () => false,
      })
    const contents = () => fs.analyzePath(path).object.contents
    for (const file of [one, two]) {
      restore(file)
      expect(contents()).toBe(file.bytes)
      expect(store.stats().fileSnapshotBytes).toBe(0)
    }
    const stream = fs.open(path, "r+")
    expect(contents()).not.toBe(two.bytes)
    ;(contents() as Uint8Array).fill(0)
    fs.close(stream)
    expect(two).toEqual(input("two"))
    restore(two)
    expect(new TextDecoder().decode(fs.readFile(path))).toBe("two")
    store.dispose()
  })

  test("does not bring back an input that was deleted before the last restore", () => {
    const eng = createFakeEngine(32 * 1024)
    const fs = eng.m.FS
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const path = "/doc/one.aux"
    const write = (text: string) => {
      const stream = fs.open(path, "w")
      fs.write(stream, new TextEncoder().encode(text), 0, text.length, 0)
      fs.close(stream)
    }
    const isThere = () => fs.analyzePath(path).exists
    const input = {
      byteInput: true,
      bytes: new TextEncoder().encode("x"),
      starts: [],
    }
    const options = (sources: Map<string, SourceVersion>) => ({
      sources,
      keeps: () => false,
    })
    const first = store.save({ kind: "base", pageNumber: 0 }).id!
    store.restore(first, options(new Map([[path, input]])))
    const base = store.save({ kind: "page", pageNumber: 1 }).id!
    write("a run wrote this")
    for (let i = 0; i < 3; i++) {
      store.restore(base, options(new Map()))
      expect(isThere()).toBe(false)
    }
    store.restore(base, options(new Map([[path, input]])))
    expect(isThere()).toBe(true)
    store.dispose()
  })

  test("preserves original FSNode identity across unlink and forward restore", () => {
    const eng = createFakeEngine(16 * 1024)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )

    const c0 = store.save({ kind: "base", pageNumber: 1 }).id!
    const stream = eng.m.FS.open("/doc/out.aux", "w")
    const originalNode = stream.node
    eng.m.FS.write(stream, new TextEncoder().encode("hello"), 0, 5, 0)
    const c1 = store.save({ kind: "page", pageNumber: 2 }).id!
    eng.m.FS.close(stream)

    // Restore backward to c0 -> out.aux does not exist
    store.restore(c0)
    expect(eng.m.FS.analyzePath("/doc/out.aux").exists).toBe(false)

    // Restore forward to c1 -> exact original FSNode and open stream restored!
    store.restore(c1)
    const info = eng.m.FS.analyzePath("/doc/out.aux")
    expect(info.exists).toBe(true)
    expect(info.object).toBe(originalNode)
    expect(eng.m.FS.streams[stream.fd!]).toBe(stream)
    expect(new TextDecoder().decode(eng.m.FS.readFile("/doc/out.aux"))).toBe(
      "hello"
    )
    store.dispose()
  })

  test("prunes dead branches and coalesces dead ancestors of kept checkpoints", () => {
    const eng = createFakeEngine(32 * 1024)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )

    const writeBlock = (blockIdx: number, val: number) => {
      const buf = new Uint8Array(BLOCK).fill(val)
      eng.writeMem(blockIdx * BLOCK, buf)
    }

    writeBlock(20, 1)
    const c0 = store.save({ kind: "base", pageNumber: 1 }).id!
    writeBlock(21, 2)
    const c1 = store.save({ kind: "page", pageNumber: 2 }).id!
    writeBlock(22, 3)
    const c2 = store.save({ kind: "page", pageNumber: 3 }).id!
    writeBlock(23, 4)
    const c3 = store.save({ kind: "page", pageNumber: 4 }).id!
    writeBlock(24, 5)
    const c4 = store.save({ kind: "page", pageNumber: 5 }).id!

    // Edit at c0 -> branch c1b, c2b, stops at c2b joining onto c2 (keeping c3, c4)
    store.restore(c0)
    writeBlock(21, 20)
    const c1b = store.save({ kind: "page", pageNumber: 2 }).id!
    writeBlock(22, 30)
    const c2b = store.save({ kind: "page", pageNumber: 3 }).id!

    // Also create an abandoned branch off c1b
    store.restore(c1b)
    writeBlock(30, 99)
    const deadLeaf = store.save({ kind: "page", pageNumber: 3 }).id!
    store.restore(c2b)

    const reclaimed = store.pruneDead([c0, c1b, c2b, c3, c4])
    expect(reclaimed).toBeGreaterThan(0)
    // Abandoned leaf is gone; dead intermediates c1, c2 were coalesced into c3!
    expect(store.has(deadLeaf)).toBe(false)
    expect(store.has(c1)).toBe(false)
    expect(store.has(c2)).toBe(false)
    expect(store.has(c3)).toBe(true)
    expect(store.has(c4)).toBe(true)

    // Restoring kept checkpoint c4 still restores exact blocks from c1, c2, c3, c4!
    store.restore(c4)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(1)
    expect(eng.m.HEAPU8[21 * BLOCK]).toBe(2)
    expect(eng.m.HEAPU8[22 * BLOCK]).toBe(3)
    expect(eng.m.HEAPU8[23 * BLOCK]).toBe(4)
    expect(eng.m.HEAPU8[24 * BLOCK]).toBe(5)
    store.dispose()
  })

  test("pruning releases a checkpoint while keeping its shared data", () => {
    const eng = createFakeEngine()
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    store.save({ kind: "base", pageNumber: 1 })
    eng.writeMem(20 * BLOCK, Uint8Array.of(7))
    const image = store.save({
      kind: "page",
      pageNumber: 2,
    }).id!
    eng.writeMem(21 * BLOCK, Uint8Array.of(9))
    const kept = store.save({ kind: "page", pageNumber: 3 }).id!
    store.restore(store.root!)
    store.pruneDead([kept])
    expect(store.has(image)).toBe(false)
    store.restore(kept)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(7)
    expect(eng.m.HEAPU8[21 * BLOCK]).toBe(9)
    store.dispose()
  })

  test("respects budget by compressing and thinning cheap far checkpoints while keeping expensive/near ones", () => {
    // 512 KiB fake heap
    const eng = createFakeEngine(512 * 1024)
    // Pre-fill heap with non-trivial incompressible pattern so deltas have real byte cost
    let seed = 999
    for (let i = FLAG_END * BLOCK; i < eng.m.HEAPU8.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      eng.m.HEAPU8[i] = (seed >>> 24) & 255
    }
    // Budget large enough for base + scratch + ~5 deltas, forcing thinning over 12 saves
    const budgetBytes = 2 * 1024 * 1024
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        budgetBytes,
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )

    const ids: number[] = []
    const root = store.save({ kind: "base", pageNumber: 1, costMs: 10 })
    expect(root.saved).toBe(true)
    ids.push(root.id!)

    // Save 12 checkpoints touching the SAME 256 KiB working set with different costMs
    const big = new Uint8Array(256 * 1024)
    for (let i = 1; i <= 12; i++) {
      for (let k = 0; k < big.length; k++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        big[k] = (seed >>> 24) & 255
      }
      eng.writeMem(FLAG_END * BLOCK, big)
      // Checkpoint 5 is an expensive slow page (500 ms); others are cheap (15 ms)
      const res = store.save({
        kind: "page",
        pageNumber: i + 1,
        costMs: i === 5 ? 500 : 15,
      })
      if (res.saved && res.id !== undefined) ids.push(res.id)
    }

    const st = store.stats()
    expect(st.totalBytes).toBeLessThanOrEqual(budgetBytes)
    expect(st.thinnedCount).toBeGreaterThan(0)
    // Expensive checkpoint 5 survived thinning because cheap pages were dropped first
    expect(store.has(ids[5]!)).toBe(true)
    store.dispose()
  })

  test("large images of the project leave room for checkpoints", () => {
    const eng = createFakeEngine()
    const budgetBytes = 2 * 1024 * 1024
    const photo = (): SourceVersion => ({
      byteInput: true,
      bytes: new Uint8Array(4 * budgetBytes),
      starts: [],
    })
    eng.sources.set("/doc/photo.png", photo())
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { budgetBytes, flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const save = (pageNumber: number) =>
      store.save({ kind: "page", pageNumber, costMs: 10 })
    for (let page = 1; page <= 5; page++) expect(save(page).saved).toBe(true)
    expect(store.stats()).toMatchObject({ checkpointCount: 5, thinnedCount: 0 })
    // Only the checkpoints still have the old one, so now they take its room.
    eng.sources.set("/doc/photo.png", photo())
    expect(save(6)).toEqual({ saved: false, reason: "budget" })
    // None of them had read it, so the next run needs no old one.
    const root = store.root!
    for (let i = 0; i < 3; i++) {
      const sources = new Map([["/doc/photo.png", photo()]])
      store.restore(root, { sources })
      expect(save(2).saved).toBe(true)
      expect(store.stats().fileSnapshotBytes).toBe(0)
    }
    store.dispose()
  })

  test("no checkpoint keeps an old image that it has not read", () => {
    const eng = createFakeEngine()
    const size = 1024 * 1024
    const path = "/doc/photo.png"
    const photo = (): SourceVersion => ({
      byteInput: true,
      bytes: new Uint8Array(size),
      starts: [],
    })
    eng.sources.set(path, photo())
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const save = (pageNumber: number, consumed?: Map<string, number>) =>
      store.save({ kind: "page", pageNumber, consumed }).id!
    const ids = [1, 2, 3].map((page) => save(page))
    const reader = save(4, new Map([[path, 1]]))
    const files = () => Math.floor(store.stats().hostStateBytes / size)
    const restore = (id: number, sources: Map<string, SourceVersion>) =>
      store.restore(id, { sources, keeps: () => false })
    expect(files()).toBe(1)
    for (let i = 0; i < 6; i++) {
      restore(ids[2 - (i % 3)]!, new Map([[path, photo()]]))
      // The present one, and the one that a checkpoint has read.
      expect(files()).toBe(2)
    }
    store.recordJoin({
      fromId: ids[0]!,
      ontoId: reader,
      restartId: ids[0]!,
      restartOrder: 1,
      differing: [],
    })
    store.deleteLeaf(reader)
    restore(ids[2]!, new Map())
    expect(files()).toBe(0)
    // One that comes back is new.
    restore(ids[0]!, new Map([[path, photo()]]))
    save(2)
    expect(files()).toBe(1)
    store.dispose()
  })

  test("failed save and failed restore leave no mixed state behind", () => {
    const eng = createFakeEngine(32 * 1024)
    const src1 = makeSource("line1\nline2\nline3\n")
    eng.sources.set("/doc/main.tex", src1)
    eng.m.FS.writeFile("/doc/main.tex", src1.bytes)
    eng.openSourceStream("/doc/main.tex", 2)

    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )

    eng.writeMem(20 * BLOCK, new Uint8Array(BLOCK).fill(0xaa))
    const c0 = store.save({ kind: "base", pageNumber: 1 }).id!

    // Failed save (api.save throws) leaves store intact AND keeps marks!
    eng.writeMem(21 * BLOCK, new Uint8Array(BLOCK).fill(0xbb))
    eng.setFailSave(true)
    expect(() => store.save({ kind: "page", pageNumber: 2 })).toThrow(
      /Untracked/
    )
    eng.setFailSave(false)
    expect(store.current).toBe(c0)
    expect(eng.bindings.marks(eng.m)[21]).toBe(1)

    // Restoring c0 undoes the unsaved 0xbb write because marks were preserved!
    store.restore(c0)
    expect(eng.m.HEAPU8[21 * BLOCK]).toBe(0)

    // Failed restore due to overlapping source edit pre-validates and mutates NOTHING!
    eng.writeMem(22 * BLOCK, new Uint8Array(BLOCK).fill(0xcc))
    const badSrc = makeSource("line1\nEDITED_LINE2\nline3\n")
    expect(() =>
      store.restore(c0, { sources: new Map([["/doc/main.tex", badSrc]]) })
    ).toThrow(/buffered/)
    // Memory, currentId, and sources are completely untouched!
    expect(eng.m.HEAPU8[22 * BLOCK]).toBe(0xcc)
    expect(eng.sources.get("/doc/main.tex")).toBe(src1)
    expect(store.isCorrupted).toBe(false)

    // Mid-restore failure marks engine corrupted and refuses save until clean recovery!
    eng.setFailRestore(true)
    expect(() => store.restore(c0)).toThrow(/Injected restore failure/)
    expect(store.isCorrupted).toBe(true)
    expect(store.save({ kind: "page", pageNumber: 2 })).toEqual({
      saved: false,
      reason: "corrupted",
    })

    // Recovery via clean full restore clears corruption and restores exact memory!
    eng.setFailRestore(false)
    store.restore(c0)
    expect(store.isCorrupted).toBe(false)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(0xaa)
    expect(eng.m.HEAPU8[22 * BLOCK]).toBe(0)

    store.dispose()
  })

  test("a kept input accepts later edits on both sides of a buffered line", () => {
    const eng = createFakeEngine(32 * 1024)
    const path = "/doc/main.tex"
    const original = makeSource("one\ntwo\nthree\n")
    eng.sources.set(path, original)
    eng.m.FS.writeFile(path, original.bytes)
    eng.openSourceStream(path, 2)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )
    const old = store.save({ kind: "page", pageNumber: 2 }).id!
    const edited = makeSource("first\ntwo\nthree\n")
    store.restore(old, { sources: new Map([[path, edited]]) })
    const fresh = store.save({ kind: "page", pageNumber: 2 }).id!
    const sources = new Map([[path, makeSource("first\ntwo\nlast\n")]])
    expect(store.canMoveSources(old, sources)).toBe(false)
    store.recordJoin({
      fromId: fresh,
      ontoId: old,
      restartId: fresh,
      restartOrder: 2,
      keptIds: [old],
      differing: [],
    })
    store.restore(old, { sources })
    expect(eng.sources.get(path)).toBe(sources.get(path))
    store.restore(old)
    expect(eng.sources.get(path)).toBe(original)
    store.dispose()
  })

  test("a disk cap spills compressed packets into independently budgeted memory", () => {
    const eng = createFakeEngine(32 * 1024)
    const disk = new Uint8Array(65536)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        maxFileBytes: 4096,
        file: {
          write(bytes, { at }) {
            disk.set(bytes, at)
            return bytes.length
          },
          read(bytes, { at }) {
            bytes.set(disk.subarray(at, at + bytes.length))
            return bytes.length
          },
        },
      }
    )
    const base = store.save({ kind: "base", pageNumber: 1 }).id!
    eng.writeMem(20 * BLOCK, new Uint8Array(BLOCK).fill(42))
    const next = store.save({ kind: "page", pageNumber: 2 }).id!
    expect(store.stats()).toMatchObject({
      compressedPackets: 1,
      rawPackets: 1,
      diskBytes: 4096,
    })
    expect(store.stats().imageBytes).toBeGreaterThan(0)
    expect(store.stats().imageBytes).toBe(BLOCK)
    store.restore(base)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(0)
    store.restore(next)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(42)
    store.dispose()
    expect(store.stats().imageBytes).toBe(0)
  })

  test("keeps what was used last in memory, and the rest in the file", () => {
    const eng = createFakeEngine(128 * 1024)
    const disk = new Uint8Array(64 * 65536)
    let reads = 0
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        recentBytes: 128 * 1024,
        file: {
          write(bytes, { at }) {
            disk.set(bytes, at)
            return bytes.length
          },
          read(bytes, { at }) {
            reads++
            bytes.set(disk.subarray(at, at + bytes.length))
            return bytes.length
          },
        },
      }
    )
    let seed = 1
    const random = () => (seed = (seed * 48271) % 2147483647)
    const images = new Map<number, Uint8Array>()
    const change = (page: number) => {
      // Random bytes, so they stay large.
      const at = (20 + (random() % 400)) * BLOCK
      eng.writeMem(at, Uint8Array.from({ length: 20_000 }, random))
      const { id } = store.save({ kind: "page", pageNumber: page })
      images.set(id!, eng.m.HEAPU8.slice(20 * BLOCK))
      expect(store.stats().recentBytes).toBeLessThanOrEqual(128 * 1024)
      expect(store.stats().imageBytes).toBe(0)
    }
    for (let page = 1; page <= 20; page++) change(page)
    expect(store.stats().diskBytes).toBeGreaterThan(100_000)
    const check = (id: number) => {
      store.restore(id)
      expect(eng.m.HEAPU8.subarray(20 * BLOCK)).toEqual(images.get(id))
    }
    for (let i = 0; i < 40; i++) {
      const ids = [...images.keys()]
      check(ids[random() % ids.length]!)
      if (i % 4 === 0) change(20 + i)
      if (i % 10 === 9) {
        const kept = ids.filter((_, n) => n % 3)
        store.pruneDead(kept)
        for (const id of ids) if (!store.has(id)) images.delete(id)
      }
    }
    expect(reads).toBeGreaterThan(0)
    // Between the same two places, as when someone types.
    change(90)
    change(91)
    const [a, b] = [...images.keys()].slice(-2) as [number, number]
    check(a)
    check(b)
    check(a)
    reads = 0
    check(b)
    check(a)
    expect(reads).toBe(0)
    store.dispose()
    expect(store.stats()).toMatchObject({
      imageBytes: 0,
      recentBytes: 0,
      compressedPackets: 0,
      rawPackets: 0,
      liveDiskBytes: 0,
    })
  })

  test.each([
    { name: "a slow file", recentBytes: 64 * 1024, isFull: false },
    { name: "a full file", recentBytes: 0, isFull: true },
  ])("skips what it has no memory to copy, with $name", (options) => {
    const eng = createFakeEngine(64 * 1024)
    const disk = new Uint8Array(16 * 65536)
    const { isFull } = options
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        recentBytes: options.recentBytes,
        file: {
          write(bytes, { at }) {
            if (isFull) return 0
            disk.set(bytes, at)
            return bytes.length
          },
          read(bytes, { at }) {
            bytes.set(disk.subarray(at, at + bytes.length))
            return bytes.length
          },
        },
      }
    )
    let seed = 1
    const save = (page: number) => {
      const random = () => (seed = (seed * 48271) % 2147483647)
      eng.writeMem(20 * BLOCK, Uint8Array.from({ length: 40_000 }, random))
      return store.save({ kind: "page", pageNumber: page })
    }
    const withoutMemory = <T>(run: () => T) => {
      const { slice } = Uint8Array.prototype
      const spy = vi
        .spyOn(Uint8Array.prototype, "slice")
        .mockImplementation(function (this: Uint8Array, ...range) {
          if (this.length >= BLOCK) throw new RangeError("No memory")
          return slice.apply(this, range) as Uint8Array<ArrayBuffer>
        })
      try {
        return run()
      } finally {
        spy.mockRestore()
      }
    }
    const first = save(1).id!
    const content = eng.m.HEAPU8.slice(20 * BLOCK)
    const before = store.stats()
    expect(withoutMemory(() => save(2))).toEqual({
      saved: false,
      reason: "budget",
    })
    const { imageBytes, recentBytes, rawPackets, compressedPackets } = before
    expect(store.stats()).toMatchObject({
      imageBytes,
      recentBytes,
      rawPackets,
      compressedPackets,
    })
    // By now the first one is only in the file, if there is room in it.
    for (let page = 2; page < 6; page++) expect(save(page).saved).toBe(true)
    withoutMemory(() => store.restore(first))
    expect(eng.m.HEAPU8.subarray(20 * BLOCK)).toEqual(content)
    store.dispose()
    expect(store.stats()).toMatchObject({
      imageBytes: 0,
      recentBytes: 0,
      rawPackets: 0,
      compressedPackets: 0,
      liveDiskBytes: 0,
    })
  })

  test("short writes fall back to RAM and failed reads require a complete restore", () => {
    const eng = createFakeEngine(32 * 1024)
    const disk = new Uint8Array(3 * 65536)
    let failWrite = false,
      failRead = false
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        file: {
          write(bytes, { at }) {
            disk.set(bytes, at)
            return bytes.length - Number(failWrite)
          },
          read(bytes, { at }) {
            bytes.set(disk.subarray(at, at + bytes.length))
            return bytes.length - Number(failRead)
          },
        },
      }
    )
    const base = store.save({ kind: "base", pageNumber: 1 }).id!
    eng.writeMem(20 * BLOCK, new Uint8Array([42]))
    failWrite = true
    expect(store.save({ kind: "page", pageNumber: 2 }).saved).toBe(true)
    expect(store.stats().imageBytes).toBeGreaterThan(0)
    expect(eng.bindings.marks(eng.m)[20]).toBe(0)
    failWrite = false
    const next = store.save({ kind: "page", pageNumber: 2 }).id!
    failRead = true
    expect(() => store.restore(base)).toThrow(/Short/)
    expect(store.isCorrupted).toBe(true)
    failRead = false
    store.restore(base)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(0)
    store.restore(next)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(42)
    store.dispose()
    expect(store.stats().rawPackets).toBe(0)
  })

  test("handles tiny budget gracefully without crashing", () => {
    const eng = createFakeEngine(32 * 1024)
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        budgetBytes: 1024, // Impossibly small (< scratchBytes)
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
      }
    )
    const res = store.save({ kind: "base", pageNumber: 1 })
    expect(res).toEqual({ saved: false, reason: "budget" })
    expect(store.root).toBeNull()
    store.dispose()
  })
})

test("a pre-existing directory survives rewind across rmdir", () => {
  const fs = createFakeEngine().m.FS
  const dir = fs.mkdir("/doc/sub")
  const tracker = new FsTracker(fs)
  const before = tracker.save()
  fs.rmdir("/doc/sub")
  const after = tracker.save()
  tracker.restore(before)
  expect(fs.analyzePath("/doc/sub").object).toBe(dir)
  tracker.restore(after)
  expect(fs.analyzePath("/doc/sub").exists).toBe(false)
})
test("no checkpoint is for files whose names were folders, or the reverse", () => {
  const input = (text: string) => ({ ...makeSource(text), byteInput: true })
  const setup = () => {
    const eng = createFakeEngine()
    eng.sources.set("/doc/a", input("a"))
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END }
    )
    const id = store.save({ kind: "base", pageNumber: 0 }).id!
    const fits = (...paths: string[]) =>
      store.canMoveSources(id, new Map(paths.map((path) => [path, input("")])))
    return { fs: eng.m.FS, fits }
  }
  const { fs, fits } = setup()
  expect(fits("/doc/a", "/doc/b/c")).toBe(true)
  // A file of the project in a folder with the name of another, and a file where
  // the run has made a folder, also when that is gone.
  expect(fits("/doc/a/c")).toBe(false)
  fs.mkdir("/doc/b")
  expect(fits("/doc/a", "/doc/b/c")).toBe(true)
  fs.rmdir("/doc/b")
  expect(fits("/doc/b")).toBe(false)
  expect(fits("/doc/a")).toBe(true)
  // What the run itself has made of one name is enough.
  fs.writeFile("/doc/d", "d")
  fs.unlink("/doc/d")
  expect(fits("/doc/a")).toBe(true)
  fs.mkdir("/doc/d")
  expect(fits("/doc/a")).toBe(false)
})
test("directory rename is refused before mutation", () => {
  const fs = createFakeEngine().m.FS
  fs.mkdir("/doc/sub")
  new FsTracker(fs)
  expect(() => fs.rename("/doc/sub", "/doc/other")).toThrow()
})
test("writing through a detached descriptor never resurrects its name", () => {
  const fs = createFakeEngine().m.FS
  const tracker = new FsTracker(fs)
  const s = fs.open("/doc/x", "w")
  fs.unlink("/doc/x")
  fs.write(s, new Uint8Array([1]), 0, 1)
  expect(tracker.save().files.has("/doc/x")).toBe(false)
})
test("detach renamed nodes before rebuilding the name table", () => {
  const fs = createFakeEngine().m.FS
  const tracker = new FsTracker(fs)
  fs.writeFile("/doc/x", "x")
  fs.writeFile("/doc/y", "y")
  const before = tracker.save()
  fs.rename("/doc/x", "/doc/z")
  fs.rename("/doc/y", "/doc/x")
  fs.rename("/doc/z", "/doc/y")
  const hashed = new Set([
    fs.analyzePath("/doc/x").object,
    fs.analyzePath("/doc/y").object,
  ])
  fs.hashAddNode = (node) => {
    expect(hashed.has(node)).toBe(false)
    hashed.add(node)
  }
  fs.hashRemoveNode = (node) => {
    expect(fs.analyzePath(fs.getPath(node)).object).toBe(node)
    hashed.delete(node)
  }
  tracker.restore(before)
  expect(new TextDecoder().decode(fs.readFile("/doc/y"))).toBe("y")
})

test.each(["QuotaExceededError", "InvalidStateError"])(
  "disable new disk writes after %s",
  (name) => {
    const eng = createFakeEngine()
    let attempts = 0
    const store = new CheckpointStore(
      eng.m,
      eng.api,
      eng.bindings,
      eng.sources,
      {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        file: {
          read: () => 0,
          write() {
            attempts++
            throw new DOMException("failed", name)
          },
        },
      }
    )
    const first = store.save({ kind: "page", pageNumber: 1 }).id!
    eng.writeMem(20 * BLOCK, new Uint8Array([65]))
    const next = store.save({ kind: "page", pageNumber: 2 }).id!
    store.restore(first)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(0)
    store.restore(next)
    expect(eng.m.HEAPU8[20 * BLOCK]).toBe(65)
    expect(attempts).toBe(1)
    expect(store.stats().liveDiskBytes).toBe(0)
    store.dispose()
  }
)

test("a cluster of timed waits is thinned before the preceding page", () => {
  const eng = createFakeEngine(32 * 1024)
  const store = new CheckpointStore(eng.m, eng.api, eng.bindings, eng.sources, {
    budgetBytes: 512 * 1024,
    flagStartBlock: FLAG_START,
    flagEndBlock: FLAG_END,
  })
  store.save({ kind: "base", pageNumber: 0 })
  const page = store.save({ kind: "page", pageNumber: 1, costMs: 15 }).id!
  for (let i = 0; i < 30; i++)
    expect(
      store.save({
        kind: "tick",
        pageNumber: 1,
        costMs: 25,
        metadataBytes: 16 * 1024,
      }).saved
    ).toBe(true)
  expect(store.stats().thinnedCount).toBeGreaterThan(0)
  expect(store.has(page)).toBe(true)
  store.dispose()
})
