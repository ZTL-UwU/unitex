import { gunzipSync } from "fflate"
import { z } from "zod"

import { sha256 } from "./sha256.ts"

/** Where TeX Live's files are in the engine's file system. */
export const texlive = "/texmf-dist"
/** The only folders that a bundle can put files in. */
const allowed = /^\/(?:texmf-dist|var\/lib\/texmf)\/(?!(?:.*\/)?\.\.?(?:\/|$))/
/** What the server refuses to serve as well. */
const maxObject = 32 * 2 ** 20
/** The largest that we know has 6 MB. */
const maxUnpacked = 128 * 2 ** 20

/**
 * Unpacked objects to keep. The one that every document needs has 7 MB, and the
 * large fonts of Chinese and Japanese up to 20 MB each.
 */
const keptBytes = 64 * 2 ** 20

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const manifestSchema = z.object({
  schema: z.literal(1),
  index: hash,
})

/**
 * Gets the object with this hash from the server, without a promise. `isAgain` if
 * the last answer was wrong, so it may not come from the browser's cache.
 */
export type FetchObject = (hash: string, isAgain?: boolean) => Uint8Array

/** The server does not have these files, or not now. */
export class TexliveError extends Error {
  override readonly name = "TexliveError"
  /** The server says that it has no such file. */
  readonly isMissing: boolean
  constructor(message: string, isMissing = false) {
    super(message)
    this.isMissing = isMissing
  }
}

/** An object of the bundle as it is after unpacking, and what is in it. */
interface Pack {
  hash: string
  gzip: boolean
}
interface Folder {
  /** Names with a line feed before and after each. */
  names: string
  /** For each name: the pack, and where the file is in it. -1 for a folder. */
  entries: number[]
  /** Only made for folders that TeX looks into. */
  known: Map<string, number> | null
}
export interface TexliveFile {
  pack: number
  offset: number
  size: number
}

/**
 * The bundle of tooling/texlive: which files there are, and in which object each
 * one is. There are 158,000, and a map of all would need 21 MB in each worker.
 * So names are kept as one text for each folder.
 */
export class Texlive {
  readonly #fetch: FetchObject
  readonly #packs: Pack[] = []
  readonly #folders = new Map<string, Folder>()
  readonly #unpacked = new Map<number, Uint8Array>()

  constructor(version: string, fetchObject: FetchObject) {
    this.#fetch = fetchObject
    const manifest = manifestSchema.safeParse(
      parse(this.#object({ hash: version, gzip: false }))
    )
    if (!manifest.success) throw new TexliveError("Unknown kind of bundle")
    this.#read(parse(this.#object({ hash: manifest.data.index, gzip: true })))
  }

  #read(index: unknown) {
    // Repeated concatenation keeps the pieces of long names alive, often
    // with the entire paths they came from. Join once per folder instead.
    const folders = new Map<string, { names: string[]; entries: number[] }>()
    const add = (path: string, pack: number, offset: number, size: number) => {
      const slash = path.lastIndexOf("/")
      const parent = path.slice(0, slash) || "/"
      let folder = folders.get(parent)
      if (!folder) {
        folder = { names: [""], entries: [] }
        folders.set(parent, folder)
        if (parent !== "/") add(parent, -1, 0, 0)
      }
      folder.names.push(path.slice(slash + 1))
      folder.entries.push(pack, offset, size)
    }
    const rows = index as [string, 0 | 1, [string, number][]][]
    for (const [id, gzip, files] of rows) {
      const pack = this.#packs.push({ hash: hash.parse(id), gzip: !!gzip }) - 1
      let offset = 0
      for (const [path, size] of files) {
        if (!allowed.test(path) || path.includes("\n") || !(size >= 0)) {
          throw new TexliveError("The bundle has a file at a wrong place")
        }
        add(path, pack, offset, size)
        offset += size
      }
    }
    for (const [path, { names, entries }] of folders) {
      names.push("")
      this.#folders.set(path, { names: names.join("\n"), entries, known: null })
    }
  }

  /** The names in a folder. Null if there is none. */
  list(path: string): string[] | null {
    const folder = this.#folders.get(path)
    return folder ? folder.names.slice(1, -1).split("\n") : null
  }

  find(path: string): TexliveFile | "folder" | null {
    if (this.#folders.has(path)) return "folder"
    const slash = path.lastIndexOf("/")
    const parent = path.slice(0, slash) || "/"
    const folder = this.#folders.get(parent)
    if (!folder) return null
    folder.known ??= new Map(this.list(parent)!.map((name, i) => [name, i]))
    const i = folder.known.get(path.slice(slash + 1))
    if (i === undefined) return null
    const { entries } = folder
    const at = i * 3
    return {
      pack: entries[at]!,
      offset: entries[at + 1]!,
      size: entries[at + 2]!,
    }
  }

  /** The path of a file somewhere below `folder`, by its name alone. */
  search(name: string, folder: string): string | null {
    if (name.includes("\n")) return null
    for (const [path, { names }] of this.#folders) {
      if (!path.startsWith(folder)) continue
      if (names.includes(`\n${name}\n`)) return `${path}/${name}`
    }
    return null
  }

  /**
   * A file by its path, or null. A pack has many small files that a document
   * reads one after the other, and each letter that someone types needs the same
   * fonts again, so the last few stay unpacked.
   */
  read(path: string): Uint8Array<ArrayBuffer> | null {
    const file = this.find(path)
    if (!file || file === "folder") return null
    let data = this.#unpacked.get(file.pack)
    if (data) this.#unpacked.delete(file.pack)
    else data = this.#object(this.#packs[file.pack]!)
    this.#unpacked.set(file.pack, data)
    let kept = 0
    for (const { length } of this.#unpacked.values()) kept += length
    for (const [pack, { length }] of this.#unpacked) {
      if (kept <= keptBytes) break
      this.#unpacked.delete(pack)
      kept -= length
    }
    return data.slice(file.offset, file.offset + file.size)
  }

  #object({ hash, gzip }: Pack): Uint8Array {
    const isGood = (data: Uint8Array) =>
      data.length <= maxObject && sha256(data) === hash
    let data = this.#fetch(hash)
    if (!isGood(data)) {
      data = this.#fetch(hash, true)
      if (!isGood(data)) {
        throw new TexliveError("A file of the bundle is damaged")
      }
    }
    if (!gzip) return data
    // The size at the end can be wrong, but then unpacking fails.
    const size = new DataView(data.buffer, data.byteOffset).getUint32(
      data.length - 4,
      true
    )
    if (size > maxUnpacked) throw new TexliveError("A file is too large")
    return gunzipSync(data, { out: new Uint8Array(size) })
  }
}

function parse(data: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(data))
  } catch {
    throw new TexliveError("A list of the bundle is damaged")
  }
}

/**
 * From our own server. A worker may wait for an answer like this, and the
 * browser keeps the files, because their names never mean anything else.
 */
export const fetchFrom =
  (url: string): FetchObject =>
  (hash, isAgain) => {
    if (isAgain) {
      // Repairs the cache for the next time. Nobody can wait for it here.
      void fetch(url + hash, { cache: "reload" })
        .then((response) => response.arrayBuffer())
        .catch(() => {})
    }
    for (let attempt = 0; ; attempt++) {
      // No cache knows the second address. What the first one redirects to may
      // be gone by now.
      const address =
        url + hash + (isAgain || attempt ? `?again=${Math.random()}` : "")
      const request = new XMLHttpRequest()
      request.open("GET", address, false)
      request.responseType = "arraybuffer"
      try {
        request.send()
      } catch {
        // No connection.
        if (attempt < 1) continue
        throw new TexliveError("The server does not answer")
      }
      if (request.status === 200) {
        return new Uint8Array(request.response as ArrayBuffer)
      }
      if (request.status !== 404 && attempt < 1) continue
      throw new TexliveError(
        `The server answered with ${request.status}`,
        request.status === 404
      )
    }
  }
