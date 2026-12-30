import { constants, type Stats } from "node:fs"
import {
  cp,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises"
import { dirname, join } from "node:path"

import type { Bytes } from "@unitex/project-model"

import { isInside } from "./environment.ts"

/** The folders that open sessions use, over all drivers of this process. */
const used = new Set<string>()

/** Exists while a build runs. If the app crashed, it is still there. */
const marker = "building"

/** A file that was written this shortly before a build stopped may be cut off. */
const recentMs = 2000

/**
 * Where the builds of one session put their files. They stay there for the next
 * session, which then builds faster. While that one is open, another session of
 * the same project gets another folder.
 *
 * A document decides what is in here, so nothing in it is trusted: links are not
 * followed, and only files of a sensible size are read.
 */
export class OutputFolder {
  /** Absolute and without links. */
  readonly path: string
  /** For files of ours, which the build reads. */
  readonly tools: string
  /** For `TEXMFVAR`. To fill it can take 15 seconds, so `stop` keeps it. */
  readonly fonts: string
  readonly #folder: string
  /** Stands for the toolchain. */
  readonly #name: string

  private constructor(folder: string, name: string) {
    this.#folder = folder
    this.#name = name
    this.path = join(folder, "out")
    this.tools = join(folder, "tools")
    this.fonts = join(folder, "fonts")
  }

  /**
   * `parent` belongs to one project. `name` stands for everything that the files
   * depend on, and `isOutdated` tells which other names are of no use any more.
   */
  static async open(
    parent: string,
    name: string,
    isOutdated: (name: string) => boolean
  ): Promise<OutputFolder> {
    await mkdir(parent, { recursive: true })
    const root = await realpath(parent)
    for (const entry of await readdir(root)) {
      const path = join(root, entry)
      const isUsed = [...used].some((folder) => isInside(folder, path))
      if (!isUsed && isOutdated(entry)) await remove(path)
    }
    let number = 0
    let folder: string
    do folder = join(root, name, String(number++))
    while (used.has(folder))
    used.add(folder)
    const output = new OutputFolder(folder, name)
    try {
      await mkdir(folder, { recursive: true })
      const crashed = await lstat(join(folder, marker)).catch(() => null)
      if (crashed) await output.clear()
      return output
    } catch (error) {
      output.release()
      throw error
    }
  }

  /** Lets another session have it. */
  release() {
    used.delete(this.#folder)
  }

  async clear() {
    await remove(this.fonts)
    await this.#clearOutput()
  }

  /** Call it after a build that was stopped. */
  async stop() {
    const before = Date.now() - recentMs
    for (const { path, info } of await listFiles(this.fonts)) {
      if (info.mtimeMs > before) await remove(path)
    }
    await this.#clearOutput()
  }

  async #clearOutput() {
    await remove(this.path)
    await rm(join(this.#folder, marker), { force: true })
  }

  /**
   * Call it before a build. `folders` are relative and will exist, because TeX
   * does not make the folder for `\include{chapters/intro}`.
   */
  async prepare(folders: Iterable<string>) {
    await writeFile(join(this.#folder, marker), "")
    await makeFolder(this.path)
    for (const folder of folders) {
      let path = this.path
      for (const name of folder.split("/")) {
        path = join(path, name)
        await makeFolder(path)
      }
    }
  }

  /**
   * Makes the folder for `fonts`. LuaTeX reads its index of all fonts only from
   * there, so it gets a copy of the first one in the person's own `caches`, or
   * else of one that the same toolchain made in `other`, an output folder.
   */
  async prepareFonts(caches: string[], other?: string) {
    if (await lstat(this.fonts).catch(() => null)) return
    await mkdir(this.fonts)
    for (const cache of caches) {
      const folder = join(cache, "luatex-cache")
      for (const kind of await readdir(folder).catch(() => [])) {
        const index = join(kind, "names")
        const info = await lstat(join(folder, index)).catch(() => null)
        if (!info?.isDirectory()) continue
        const copy = join(this.fonts, "luatex-cache", index)
        await cp(join(folder, index), copy, { recursive: true })
        return
      }
    }
    const root = other && (await realpath(other).catch(() => null))
    if (root) await this.#copyIndexFrom(root)
  }

  async #copyIndexFrom(root: string) {
    const slots = join(root, this.#name)
    for (const number of await readdir(slots).catch(() => [])) {
      const slot = join(slots, number)
      const kinds = join(slot, "fonts", "luatex-cache")
      for (const kind of await readdir(kinds).catch(() => [])) {
        const copy = join(this.fonts, "luatex-cache", kind, "names")
        const isDone = await copyIndex(slot, kind, copy).catch(() => false)
        if (isDone) return
        await remove(copy)
      }
    }
  }

  /** Call it after a build that ended by itself. Otherwise `stop`. */
  async finish() {
    await rm(join(this.#folder, marker), { force: true })
  }

  /** Differs after the file was written. Null if there is none. */
  async stamp(path: string): Promise<string | null> {
    const info = await lstat(path, { bigint: true }).catch(() => null)
    return info && `${info.ino} ${info.size} ${info.mtimeNs}`
  }

  /** Null if there is no such file. Throws a `TooLarge` over `maxBytes`. */
  async read(path: string, maxBytes: number): Promise<Bytes | null> {
    const folder = await realpath(dirname(path)).catch(() => null)
    if (folder === null || !isInside(folder, this.path)) return null
    // Windows has neither flag. There, only an administrator can make links.
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants
    // Without O_NONBLOCK, opening a pipe would wait for ever.
    const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
    const file = await open(path, flags).catch(() => null)
    if (!file) return null
    try {
      const info = await file.stat()
      if (!info.isFile()) return null
      if (info.size > maxBytes) throw new TooLarge(path)
      const data = new Uint8Array(info.size)
      let length = 0
      while (length < data.length) {
        const { bytesRead } = await file.read(data, length)
        if (bytesRead === 0) break
        length += bytesRead
      }
      return length === data.length ? data : data.slice(0, length)
    } finally {
      await file.close()
    }
  }

  /** The size of all files together. */
  async size(): Promise<number> {
    const files = await Promise.all([this.path, this.fonts].map(listFiles))
    return files.flat().reduce((bytes, { info }) => bytes + info.size, 0)
  }
}

const maxIndexBytes = 64 * 1024 * 1024

/**
 * Copies an index that a build made. `slot` is without links. False if there is none, or if it may be
 * half written: a build runs there, was cut off or has only just ended.
 */
async function copyIndex(slot: string, kind: string, copy: string) {
  const folder = join(slot, "fonts", "luatex-cache", kind, "names")
  // A build can put a link in the place of any of these.
  if ((await realpath(folder)) !== folder) return false
  const isBuilding = () =>
    lstat(join(slot, marker)).then(
      () => true,
      () => false
    )
  if (await isBuilding()) return false
  const before = Date.now() - recentMs
  let left = maxIndexBytes
  await mkdir(copy, { recursive: true })
  const names = await readdir(folder)
  for (const name of names) {
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants
    const flags = O_RDONLY | O_NOFOLLOW | O_NONBLOCK
    const file = await open(join(folder, name), flags)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.mtimeMs > before) return false
      left -= info.size
      if (left < 0) return false
      await writeFile(join(copy, name), await file.readFile())
    } finally {
      await file.close()
    }
  }
  return names.length > 0 && !(await isBuilding())
}

async function listFiles(folder: string) {
  const entries = await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }).catch(() => [])
  const files: { path: string; info: Stats }[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const info = await lstat(path).catch(() => null)
    if (info) files.push({ path, info })
  }
  return files
}

export class TooLarge extends Error {
  override readonly name = "TooLarge"
}

/** Replaces anything that is no folder, such as a link to one. */
async function makeFolder(path: string) {
  const info = await lstat(path).catch(() => null)
  if (info?.isDirectory()) return
  if (info) await rm(path)
  await mkdir(path)
}

/** Windows keeps files for a moment after the program that had them open. */
const remove = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 5 })
