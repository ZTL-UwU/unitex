// Node harness for the format dump, font database and offline proof only.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { pathToFileURL } from "node:url"

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
export const root = "/texmf-dist"
export const epoch = 1772323200
export const env = {
  HOME: "/home/user",
  LC_ALL: "C",
  TZ: "UTC",
  SOURCE_DATE_EPOCH: String(epoch),
  FORCE_SOURCE_DATE: "1",
  TEXMFCNF: root + "/web2c",
  TEXMFDIST: root,
  TEXMFMAIN: root,
  TEXMF: "!!" + root,
  TEXMFDBS: "!!" + root,
  openout_any: "a",
  TEXMFCACHE: "/var/lib/texmf",
  TEXFORMATS: root + "/web2c",
}

// Keep only directory listings and sizes until LuaHBTeX reads a file.
// In particular, looking for a font must not download all the fonts.
function mount(FS, sizes, read, onRead) {
  const dirs = new Map()
  for (const name of sizes.keys()) {
    for (let p = name; p !== "/"; p = posix.dirname(p)) {
      const dir = posix.dirname(p)
      if (!dirs.has(dir)) dirs.set(dir, new Set())
      const children = dirs.get(dir)
      const base = posix.basename(p)
      if (children.has(base)) break
      children.add(base)
    }
  }
  const missing = new FS.ErrnoError(44)
  const time = new Date(epoch * 1000)
  const ops = {
    getattr(node) {
      const size = sizes.get(node.path) ?? 4096
      return {
        dev: 1,
        ino: node.id,
        mode: node.mode,
        nlink: 1,
        uid: 0,
        gid: 0,
        rdev: 0,
        size,
        atime: time,
        mtime: time,
        ctime: time,
        blksize: 4096,
        blocks: Math.ceil(size / 4096),
      }
    },
    lookup(parent, name) {
      if (!dirs.get(parent.path)?.has(name)) throw missing
      return make(parent, name, parent.path + "/" + name)
    },
    readdir(node) {
      return [".", "..", ...dirs.get(node.path)]
    },
  }
  const streams = {
    read(stream, to, at, n, pos) {
      onRead(stream.node.path)
      const bytes = (stream.bytes ??= read(stream.node.path))
      const part = bytes.subarray(pos, pos + n)
      to.set(part, at)
      return part.length
    },
    llseek(stream, offset, whence) {
      if (whence === 1) offset += stream.position
      if (whence === 2) offset += sizes.get(stream.node.path)
      if (offset < 0) throw new FS.ErrnoError(28)
      return offset
    },
  }
  function make(parent, name, path) {
    const node = FS.createNode(
      parent,
      name,
      dirs.has(path) ? 0o40555 : 0o100444,
      0
    )
    Object.assign(node, { path, node_ops: ops, stream_ops: streams })
    return node
  }
  FS.mkdir(root)
  FS.mount({ mount: () => make(null, "/", root) }, {}, root)
  // Luaotfload writes new entries beside the supplied name database.
  for (const path of sizes.keys())
    if (path.startsWith("/var/")) {
      FS.mkdirTree(posix.dirname(path))
      FS.writeFile(path, read(path))
      const { node } = FS.lookupPath(path)
      const ops = node.stream_ops
      node.stream_ops = {
        ...ops,
        read(...args) {
          onRead(path)
          return ops.read(...args)
        },
      }
    }
}

export async function engine(folder) {
  const create = (await import(pathToFileURL(join(folder, "host.mjs")))).default
  const bytes = readFileSync(join(folder, "host.wasm"))
  const module = new WebAssembly.Module(bytes)
  /** `onRead` gets the path of each file of the bundle that the engine reads. */
  function run(sizes, read, files, args, onRead = () => {}) {
    let log = ""
    const print = (line) => {
      log += line + "\n"
    }
    const M = create({
      noInitialRun: true,
      noExitRuntime: true,
      thisProgram: "/usr/bin/luahbtex",
      print,
      printErr: print,
      stdin: () => null,
      instantiateWasm: (imports, done) =>
        done(new WebAssembly.Instance(module, imports), module),
      preRun: [(m) => Object.assign(m.ENV, env)],
    })
    M.tick = () => 0
    const { FS } = M
    for (const path of ["/usr/bin", "/doc", "/home/user", "/var/lib/texmf"])
      FS.mkdirTree(path)
    FS.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
    mount(FS, sizes, read, onRead)
    FS.chdir("/doc")
    for (const [path, data] of files) {
      FS.mkdirTree(posix.dirname("/doc/" + path))
      FS.writeFile(path, data)
    }
    let code
    try {
      code = M.callMain([
        "-no-shell-escape",
        "-halt-on-error",
        "-interaction=nonstopmode",
        "-progname=lualatex",
        ...args,
      ])
    } catch (error) {
      if (error.name !== "ExitStatus") throw error
      code = error.status
    }
    if (code) throw new Error(log.slice(-2500))
    return FS
  }
  return { run, hash: sha(bytes) }
}
