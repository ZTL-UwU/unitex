// An engine that can wait, be copied while it waits, and be put back.
const O_ACCMODE = 3
export async function open(create, { module, packs, env = {} }) {
  let out = ""
  const M = await create({ noInitialRun: true, noExitRuntime: true, thisProgram: "/usr/bin/luahbtex", print: (s) => (out += s + "\n"), printErr: (s) => (out += s + "\n"),
    instantiateWasm: (imports, done) => { WebAssembly.instantiate(module, imports).then((i) => done(i, module)); return {} },
    preRun: [(M) => Object.assign(M.ENV, { HOME: "/home/user", SOURCE_DATE_EPOCH: "1700000000", FORCE_SOURCE_DATE: "1", LC_ALL: "C", ...env })] })
  const { FS } = M, dirs = new Set(["/"]), written = new Set(), original = new Map(); let opened = new Set()
  // What was written since the engine was last at the snapshot `at`.
  let dirty = new Set(), at = null
  const mk = (d) => { if (dirs.has(d)) return; mk(d.slice(0, d.lastIndexOf("/")) || "/"); try { FS.mkdir(d) } catch {} dirs.add(d) }
  const put = (name, data) => { mk(name.slice(0, name.lastIndexOf("/")) || "/"); FS.writeFile(name, data, { canOwn: true }) }
  put("/usr/bin/luahbtex", new Uint8Array(1)); mk("/doc")
  for (const { index, bytes } of packs) for (const [name, at, n] of index) put(name, bytes.subarray(at, at + n))
  FS.chdir("/doc")
  const { open: openFile } = FS
  // What a file had before it was first opened for writing, which empties it.
  const peek = (path) => { try { const { node } = FS.lookupPath(path); return node.contents.slice(0, node.usedBytes) } catch { return null } }
  FS.open = (path, flags, ...rest) => {
    const writes = typeof flags === "string" ? /[wa+]/.test(flags) : flags & O_ACCMODE, before = writes ? peek(path) : null
    const s = openFile(path, flags, ...rest)
    opened.add(s.path)
    if (writes) { dirty.add(s.path); written.add(s.path); if (!original.has(s.path)) original.set(s.path, before) }
    return s
  }
  const memory = () => new Uint8Array(M.wasmMemory.buffer)
  const writing = (s) => new Set(s.streams.filter((x) => x.flags & O_ACCMODE).map((x) => x.path))
  /** True if it waits, false if it ended. */
  const run = (work) => { try { return work() } catch (e) { if (e?.name !== "ExitStatus") throw e; return false } }
  return {
    M, FS, put, written, get out() { return out },
    start: (args) => { let waits = false; run(() => M.callMain([...args])); waits = M._host_waits() === 1; return waits },
    goOn: () => run(() => M._host_go_on() === 1),
    sync: () => M._host_sync_files(),
    snapshot() {
      const end = M._sbrk(0), files = new Map(), streams = []
      for (const path of written) { let node; try { node = FS.lookupPath(path).node } catch { continue } if (FS.isFile(node.mode)) files.set(path, node.contents.slice(0, node.usedBytes)) }
      for (const s of FS.streams) if (s && s.fd > 2) streams.push({ fd: s.fd, path: s.path, flags: s.flags, position: s.position })
      at = { memory: memory().slice(0, end), stack: M.stackSave(), files, streams, out, opened: new Set(opened) }; dirty = writing(at)
      return at
    },
    restore(s) {
      const before = M._sbrk(0)
      // The break itself is in the memory, so this only makes room.
      if (s.memory.length > before) M._sbrk(s.memory.length - before)
      const heap = memory(); heap.set(s.memory)
      if (before > s.memory.length) heap.fill(0, s.memory.length, before)
      M.stackRestore(s.stack)
      for (const st of [...FS.streams]) if (st && st.fd > 2) FS.closeStream(st.fd)
      for (const path of written) if (!s.files.has(path)) { const data = original.get(path); if (data) put(path, data.slice()); else try { FS.unlink(path) } catch {} }
      for (const [path, data] of s.files) if (at !== s || dirty.has(path)) { put(path, data.slice()); written.add(path) }
      for (const { fd, path, flags, position } of s.streams) { const { node } = FS.lookupPath(path); FS.createStream({ node, path, id: node.id, flags, mode: node.mode, seekable: true, position, stream_ops: node.stream_ops, node_ops: node.node_ops, ungotten: [], error: false }, fd) }
      at = s; dirty = writing(s); out = s.out; opened = new Set(s.opened)
    },
  }
}
