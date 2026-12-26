import {
  join,
  now,
  split,
  StorageFull,
  type FileNode,
  type FolderNode,
  type Node,
  type Store,
} from "./store.ts"

// WASI's own numbers.
const errors = {
  badFile: 8,
  exists: 20,
  invalid: 28,
  isFolder: 31,
  noEntry: 44,
  noSpace: 51,
  noSystemCall: 52,
  notFolder: 54,
  notEmpty: 55,
  notAllowed: 63,
  notSeekable: 70,
}
const fileTypes = { device: 2, folder: 3, file: 4 }

/** The program ended by itself. */
export class ProgramExit extends Error {
  override readonly name = "ProgramExit"
}

interface OpenFile {
  path: string
  node: Node
  position: number
  appends: boolean
  names?: string[]
}

export interface WasiOptions {
  store: Store
  args: string[]
  env: Record<string, string>
  /** What it prints, as 1 or as 2 for errors. */
  print(text: string): void
  sleep(ms: number): void
}

/**
 * The calls that Rust's standard library makes, on the files of a store. This is
 * all that the core gets of its surroundings: no network, and no other files.
 */
export function wasi({ store, args, env, print, sleep }: WasiOptions) {
  let memory!: WebAssembly.Memory
  // Folder 3 is "/", from which it opens everything.
  const root = { path: "/", node: store.root, position: 0, appends: false }
  const files: (OpenFile | undefined)[] = [
    undefined,
    undefined,
    undefined,
    root,
  ]
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const environment = Object.entries(env).map(
    ([key, value]) => `${key}=${value}`
  )

  const view = () => new DataView(memory.buffer)
  const bytes = (at: number, length: number) =>
    new Uint8Array(memory.buffer, at, length)
  const path = (fd: number, at: number, length: number) => {
    const text = decoder.decode(bytes(at, length))
    return text.startsWith("/") ? text : join(files[fd]?.path ?? "/", text)
  }
  const nanoseconds = (ms: number) => BigInt(Math.round(ms * 1000)) * 1000n

  const writeStat = (node: Node, at: number) => {
    const data = view()
    data.setBigUint64(at, 1n, true)
    data.setBigUint64(at + 8, BigInt(node.ino), true)
    data.setUint8(at + 16, node.kids ? fileTypes.folder : fileTypes.file)
    data.setBigUint64(at + 24, BigInt(node.kids ? 1 : node.links), true)
    data.setBigUint64(at + 32, BigInt(node.kids ? 0 : node.size), true)
    for (const time of [40, 48, 56]) {
      data.setBigUint64(at + time, nanoseconds(node.mtime), true)
    }
    return 0
  }
  const writeList = (items: string[]) => (pointers: number, at: number) => {
    const data = view()
    for (const [i, item] of items.entries()) {
      const text = encoder.encode(`${item}\0`)
      data.setUint32(pointers + 4 * i, at, true)
      bytes(at, text.length).set(text)
      at += text.length
    }
    return 0
  }
  const writeSizes = (items: string[]) => (count: number, size: number) => {
    const all = items.reduce(
      (n, item) => n + encoder.encode(item).length + 1,
      0
    )
    view().setUint32(count, items.length, true)
    view().setUint32(size, all, true)
    return 0
  }
  const parts = (at: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      bytes(
        view().getUint32(at + 8 * i, true),
        view().getUint32(at + 8 * i + 4, true)
      )
    )

  const file = (fd: number) => files[fd]
  const fileNode = (fd: number): FileNode => {
    const node = files[fd]?.node
    if (!node) throw new Failed(errors.badFile)
    if (node.kids) throw new Failed(errors.isFolder)
    return node
  }
  const find = (path: string): Node => {
    const node = store.find(path)
    if (!node) throw new Failed(errors.noEntry)
    return node
  }
  const place = (path: string) => {
    const place = store.place(path)
    if (!place) throw new Failed(errors.noEntry)
    return place
  }
  const free = (path: string) => {
    if (store.find(path)) throw new Failed(errors.exists)
    return place(path)
  }
  const add = (
    { folder, name }: { folder: FolderNode; name: string },
    node: Node
  ) => {
    folder.kids.set(name, node)
    folder.mtime = now()
  }
  const setTimes = (node: Node, time: bigint, flags: number) => {
    if (flags & 4) node.mtime = Number(time) / 1e6
    if (flags & 8) node.mtime = now()
    return 0
  }
  const read = (fd: number, at: number, count: number, from: number) => {
    const node = fileNode(fd)
    let done = 0
    for (const part of parts(at, count)) {
      const got = store.readAt(node, from + done, part)
      done += got
      if (got < part.length) break
    }
    return done
  }

  const calls = {
    args_get: writeList(args),
    args_sizes_get: writeSizes(args),
    environ_get: writeList(environment),
    environ_sizes_get: writeSizes(environment),
    clock_time_get(clock: number, _precision: bigint, at: number) {
      const time = clock === 0 ? now() : performance.now()
      view().setBigUint64(at, nanoseconds(time), true)
      return 0
    },
    clock_res_get(_clock: number, at: number) {
      view().setBigUint64(at, 1000n, true)
      return 0
    },
    random_get(at: number, length: number) {
      const random = new Uint8Array(length)
      for (let i = 0; i < length; i += 65_536) {
        crypto.getRandomValues(random.subarray(i, i + 65_536))
      }
      bytes(at, length).set(random)
      return 0
    },
    sched_yield: () => 0,
    proc_exit(code: number) {
      throw new ProgramExit(`The program ended with ${code}`)
    },
    /** Only waits for the clock. */
    poll_oneoff(from: number, to: number, count: number, got: number) {
      const data = view()
      let wait = 0
      for (let i = 0; i < count; i++) {
        const [event, answer] = [from + 48 * i, to + 32 * i]
        const type = data.getUint8(event + 8)
        if (type === 0) {
          const time = Number(data.getBigUint64(event + 24, true)) / 1e6
          const isUntil = data.getUint16(event + 40, true) & 1
          const isWall = data.getUint32(event + 16, true) === 0
          const start = isWall ? now() : performance.now()
          wait = Math.max(wait, isUntil ? time - start : time)
        }
        data.setBigUint64(answer, data.getBigUint64(event, true), true)
        data.setUint16(answer + 8, 0, true)
        data.setUint8(answer + 10, type)
      }
      sleep(wait)
      view().setUint32(got, count, true)
      return 0
    },
    fd_prestat_get(fd: number, at: number) {
      if (fd !== 3) return errors.badFile
      view().setUint8(at, 0)
      view().setUint32(at + 4, 1, true)
      return 0
    },
    fd_prestat_dir_name(_fd: number, at: number) {
      bytes(at, 1)[0] = 47 // "/"
      return 0
    },
    fd_fdstat_get(fd: number, at: number) {
      const open = file(fd)
      if (fd > 2 && !open) return errors.badFile
      const kind = open?.node.kids ? fileTypes.folder : fileTypes.file
      const data = view()
      data.setUint8(at, open ? kind : fileTypes.device)
      data.setUint16(at + 2, open?.appends ? 1 : 0, true)
      data.setBigUint64(at + 8, 2n ** 64n - 1n, true)
      data.setBigUint64(at + 16, 2n ** 64n - 1n, true)
      return 0
    },
    fd_fdstat_set_flags: () => 0,
    fd_filestat_get(fd: number, at: number) {
      const open = file(fd)
      if (open) return writeStat(open.node, at)
      bytes(at, 64).fill(0)
      view().setUint8(at + 16, fileTypes.device)
      return 0
    },
    fd_filestat_set_size(fd: number, size: bigint) {
      store.truncate(fileNode(fd), Number(size))
      return 0
    },
    fd_filestat_set_times: (
      fd: number,
      _access: bigint,
      time: bigint,
      flags: number
    ) => {
      const open = file(fd)
      return open ? setTimes(open.node, time, flags) : errors.badFile
    },
    fd_close(fd: number) {
      if (fd > 2 && !file(fd)) return errors.badFile
      files[fd] = undefined
      return 0
    },
    fd_sync: () => 0,
    fd_datasync: () => 0,
    fd_read(fd: number, at: number, count: number, got: number) {
      const open = file(fd)
      // There is nothing to read from standard input.
      const done = open ? read(fd, at, count, open.position) : 0
      if (open) open.position += done
      view().setUint32(got, done, true)
      return 0
    },
    fd_pread(fd: number, at: number, count: number, from: bigint, got: number) {
      const done = read(fd, at, count, Number(from))
      view().setUint32(got, done, true)
      return 0
    },
    fd_write(fd: number, at: number, count: number, got: number) {
      const open = file(fd)
      let done = 0
      for (const part of parts(at, count)) {
        if (open) {
          const node = fileNode(fd)
          if (open.appends) open.position = node.size
          store.writeAt(node, open.position, part)
          open.position += part.length
        } else {
          print(decoder.decode(part))
        }
        done += part.length
      }
      view().setUint32(got, done, true)
      return 0
    },
    fd_seek(fd: number, offset: bigint, whence: number, at: number) {
      const open = file(fd)
      if (!open) return errors.notSeekable
      const base = [0, open.position, open.node.kids ? 0 : open.node.size]
      const position = base[whence]! + Number(offset)
      if (position < 0) return errors.invalid
      open.position = position
      view().setBigUint64(at, BigInt(position), true)
      return 0
    },
    fd_tell(fd: number, at: number) {
      const open = file(fd)
      if (!open) return errors.badFile
      view().setBigUint64(at, BigInt(open.position), true)
      return 0
    },
    fd_readdir(
      fd: number,
      at: number,
      length: number,
      cookie: bigint,
      used: number
    ) {
      const open = file(fd)
      if (!open?.node.kids) return errors.notFolder
      if (cookie === 0n || !open.names) {
        open.names = [".", "..", ...store.names(open.node, open.path)]
      }
      let done = 0
      for (
        let i = Number(cookie);
        i < open.names.length && done < length;
        i++
      ) {
        const name = encoder.encode(open.names[i])
        const node = open.node.kids.get(open.names[i]!)
        const entry = new Uint8Array(24 + name.length)
        const head = new DataView(entry.buffer)
        head.setBigUint64(0, BigInt(i + 1), true)
        head.setBigUint64(8, BigInt(node?.ino ?? 1), true)
        head.setUint32(16, name.length, true)
        head.setUint8(
          20,
          !node || node.kids ? fileTypes.folder : fileTypes.file
        )
        entry.set(name, 24)
        // The last one can be cut off. Then it asks for it again.
        const part = entry.subarray(0, length - done)
        bytes(at + done, part.length).set(part)
        done += part.length
      }
      view().setUint32(used, done, true)
      return 0
    },
    path_filestat_get: (
      fd: number,
      _flags: number,
      at: number,
      length: number,
      to: number
    ) => writeStat(find(path(fd, at, length)), to),
    path_filestat_set_times: (
      fd: number,
      _lookup: number,
      at: number,
      length: number,
      _access: bigint,
      time: bigint,
      flags: number
    ) => setTimes(find(path(fd, at, length)), time, flags),
    path_open(
      fd: number,
      _lookup: number,
      at: number,
      length: number,
      how: number,
      rights: bigint,
      _inherited: bigint,
      flags: number,
      to: number
    ) {
      const [creates, isFolder, isNew, empties] = [1, 2, 4, 8].map(
        (f) => how & f
      )
      const full = path(fd, at, length)
      let node = store.find(full)
      if (node) {
        if (creates && isNew) return errors.exists
        if (isFolder && !node.kids) return errors.notFolder
        if (node.kids && rights & 64n && !isFolder) return errors.isFolder
        if (empties && !node.kids) store.truncate(node, 0)
      } else {
        if (!creates) return errors.noEntry
        node = store.file()
        add(place(full), node)
      }
      let number = 4
      while (files[number]) number++
      files[number] = {
        path: `/${split(full).join("/")}`,
        node,
        position: 0,
        appends: !!(flags & 1),
      }
      view().setUint32(to, number, true)
      return 0
    },
    path_create_directory(fd: number, at: number, length: number) {
      add(free(path(fd, at, length)), store.newFolder())
      return 0
    },
    path_unlink_file(fd: number, at: number, length: number) {
      const full = path(fd, at, length)
      if (find(full).kids) return errors.isFolder
      store.removePath(full)
      return 0
    },
    path_remove_directory(fd: number, at: number, length: number) {
      const full = path(fd, at, length)
      const node = find(full)
      if (!node.kids) return errors.notFolder
      if (store.names(node, full).length > 0) return errors.notEmpty
      store.removePath(full)
      return 0
    },
    path_rename(
      fd: number,
      at: number,
      length: number,
      toFd: number,
      toAt: number,
      toLength: number
    ) {
      const from = path(fd, at, length)
      const node = find(from)
      const target = place(path(toFd, toAt, toLength))
      const old = store.child(target.folder, target.name, target.at)
      if (old === node) return 0
      if (old?.kids?.size) return errors.notEmpty
      store.move(place(from), target)
      return 0
    },
    path_link(
      fd: number,
      _flags: number,
      at: number,
      length: number,
      toFd: number,
      toAt: number,
      toLength: number
    ) {
      const node = find(path(fd, at, length))
      if (node.kids) return errors.notAllowed
      const to = path(toFd, toAt, toLength)
      free(to)
      store.link(node, to)
      return 0
    },
    path_readlink: () => errors.invalid,
    path_symlink: () => errors.noSystemCall,
  }

  const imports = Object.fromEntries(
    Object.entries(calls).map(([name, call]) => [
      name,
      (...input: never[]) => {
        try {
          return (call as (...input: never[]) => number)(...input)
        } catch (error) {
          if (error instanceof Failed) return error.code
          if (error instanceof StorageFull) return errors.noSpace
          throw error
        }
      },
    ])
  )
  return {
    imports,
    use(theMemory: WebAssembly.Memory) {
      memory = theMemory
    },
  }
}

/** Becomes the number that a call returns. */
class Failed {
  readonly code: number
  constructor(code: number) {
    this.code = code
  }
}
