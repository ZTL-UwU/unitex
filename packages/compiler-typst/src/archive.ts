import type { Bytes } from "@unitex/project-model"

import type { ArchiveProblem } from "./messages.ts"

export class ArchiveError extends Error {
  override readonly name = "ArchiveError"
  readonly problem: ArchiveProblem

  constructor(problem: ArchiveProblem, detail: string) {
    super(detail)
    this.problem = problem
  }
}

const damaged = (detail: string) => new ArchiveError("damaged", detail)

export interface ArchiveLimits {
  /** After decompression, for the whole archive. */
  bytes: number
  files: number
}

/**
 * Reads the regular files of a `.tar.gz`. Links and special files are left out,
 * and so is a file whose name points outside the archive.
 */
export async function unpack(
  archive: Bytes,
  limits: ArchiveLimits
): Promise<Map<string, Bytes>> {
  const tar = await gunzip(archive, limits.bytes)
  const files = new Map<string, Bytes>()
  let longName: string | null = null

  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) break
    checkSum(header)
    const size = octal(header.subarray(124, 136))
    const start = at + 512
    if (start + size > tar.length) throw damaged("A file is cut off")
    const content = tar.subarray(start, start + size)
    at = start + Math.ceil(size / 512) * 512

    const type = String.fromCharCode(header[156]!)
    if (type === "x") longName = paxPath(content) ?? longName
    else if (type === "L") longName = text(content)
    // "g" and "K" hold global settings and long link targets.
    else if (type !== "g" && type !== "K") {
      const name: string = longName ?? headerName(header)
      longName = null
      const path = safePath(name)
      if ((type !== "0" && type !== "\0") || path === null) continue
      files.set(path, content)
      if (files.size > limits.files) {
        throw new ArchiveError("too-large", "Too many files")
      }
    }
  }
  return files
}

async function gunzip(data: Bytes, limit: number): Promise<Bytes> {
  const chunks: Bytes[] = []
  let length = 0
  const reader = new Blob([data])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader()
  for (;;) {
    const { done, value } = await reader.read().catch((error: unknown) => {
      throw damaged(String(error))
    })
    if (done) break
    length += value.length
    if (length > limit) {
      void reader.cancel().catch(() => {})
      throw new ArchiveError("too-large", `Over ${limit} bytes`)
    }
    chunks.push(value)
  }
  return concat(chunks, length)
}

export function concat(chunks: Bytes[], length: number): Bytes {
  const all = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    all.set(chunk, at)
    at += chunk.length
  }
  return all
}

/** Up to the first zero byte. */
function text(bytes: Uint8Array): string {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

function octal(field: Uint8Array): number {
  const digits = text(field).trim()
  if (!/^[0-7]+$/.test(digits)) throw damaged("Not a number")
  return parseInt(digits, 8)
}

function checkSum(header: Uint8Array) {
  // The field itself counts as spaces.
  const sum = header.reduce(
    (sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte),
    0
  )
  if (sum !== octal(header.subarray(148, 156))) throw damaged("Wrong checksum")
}

function headerName(header: Uint8Array): string {
  const name = text(header.subarray(0, 100))
  // GNU tar uses these bytes for something else, and says so with a space.
  const isPosix = text(header.subarray(257, 263)) === "ustar"
  const prefix = isPosix ? text(header.subarray(345, 500)) : ""
  return prefix ? `${prefix}/${name}` : name
}

/** The `path` of an extended header, a list of `<length> <key>=<value>\n`. */
function paxPath(content: Uint8Array): string | null {
  let path: string | null = null
  for (let at = 0; at < content.length;) {
    const space = content.indexOf(32, at)
    const length = Number(new TextDecoder().decode(content.slice(at, space)))
    if (space < 0 || !(length > space - at)) throw damaged("Extended header")
    const record = new TextDecoder().decode(
      content.subarray(space + 1, at + length - 1)
    )
    if (record.startsWith("path=")) path = record.slice(5)
    at += length
  }
  return path
}

/** Null if the name points outside the archive. */
function safePath(name: string): string | null {
  if (name.startsWith("/") || /[\\\0]/.test(name)) return null
  const parts = name.split("/").filter((part) => part !== "" && part !== ".")
  return parts.length === 0 || parts.includes("..") ? null : parts.join("/")
}
