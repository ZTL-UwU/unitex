import { Inflate, zipSync, type Zippable } from "fflate"

import type { Bytes } from "./bytes.ts"
import {
  IMPORT_LIMITS,
  Importer,
  type ExportedFile,
  type ImportLimits,
  type ImportResult,
  type RawFile,
} from "./import-export.ts"
import { decodeUtf8, decodeUtf8Lossy, encodeUtf8 } from "./utf8.ts"

/**
 * An extra field that `exportZip` adds to each file, saying whether it is text.
 * Other programs ignore it. The number is not in the zip specification's list,
 * and the content starts with our name in case someone else uses it too.
 */
const KIND_FIELD = 0x7475
const KIND_PREFIX = "unitex:"

/** Packs what `exportFiles` returned. */
export function exportZip(files: readonly ExportedFile[]): Bytes {
  const entries = Object.create(null) as Zippable
  for (const { path, bytes, kind } of files) {
    const extra = { [KIND_FIELD]: encodeUtf8(KIND_PREFIX + kind) }
    entries[path] = [bytes, { extra }]
  }
  return zipSync(entries)
}

/** One line of the archive's table of contents. */
interface ZipEntry {
  path: string
  nameIsUtf8: boolean
  encrypted: boolean
  method: number
  crc: number
  packedSize: number
  size: number
  /** The Unix file type, or 0 if the archive has none. */
  type: number
  offset: number
  kind: RawFile["kind"]
}

const FOLDER = 0x4000
const REGULAR_FILE = 0x8000

/**
 * Checks and unpacks an archive from anyone. Decides between text and binary
 * like `importFiles`.
 *
 * Nothing the archive says about itself is trusted. Files are unpacked in small
 * steps and the limits count what comes out, also for files that are skipped.
 * No more is read than the archive is long, so entries that share their data
 * cannot multiply the work either.
 *
 * This works in one go. Use a worker for a large archive.
 */
export function importZip(
  zip: Uint8Array,
  limits: ImportLimits = IMPORT_LIMITS
): ImportResult {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  const end = findEnd(view)
  if (end === null) return { ok: false, problem: "not-a-zip" }
  const claimed = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  if (
    view.getUint16(end + 4, true) !== 0 ||
    claimed === 0xffff ||
    at === 0xffffffff
  ) {
    return { ok: false, problem: "unsupported" }
  }

  const importer = new Importer(limits)
  let unpacked = 0
  let read = 0
  for (let count = 0; at < end; count++) {
    // Some programs put further records here.
    if (count >= claimed && !isEntry(view, at)) break
    if (count >= limits.entries) {
      return { ok: false, problem: "too-many-entries" }
    }
    const next = readEntry(zip, view, at, end)
    if (!next) return { ok: false, problem: "damaged" }
    at = next.end
    const { entry } = next
    const { path, kind } = entry
    const skip = (
      reason: "encrypted" | "link" | "compression" | "damaged" | "too-large"
    ) => void importer.skipped.push({ path, reason })

    if (!entry.nameIsUtf8) {
      importer.skipped.push({ path, reason: "name-encoding" })
      continue
    }
    // Folders exist through their files.
    if (path.endsWith("/") || entry.type === FOLDER) continue
    if (entry.type !== 0 && entry.type !== REGULAR_FILE) {
      skip("link")
      continue
    }
    const accepted = importer.accept(path, kind)
    if (accepted === null) continue
    if (entry.encrypted) {
      skip("encrypted")
      continue
    }
    if (entry.method !== 0 && entry.method !== 8) {
      skip("compression")
      continue
    }
    const packed = findData(zip, view, entry)
    if (!packed) {
      skip("damaged")
      continue
    }
    read += packed.length
    if (read > zip.length) return { ok: false, problem: "damaged" }

    const room = limits.totalBytes - unpacked
    const result = unpack(packed, entry, Math.min(limits.fileBytes, room))
    unpacked += result.size
    if (unpacked > limits.totalBytes) return { ok: false, problem: "too-large" }
    if (!result.bytes) skip(result.problem)
    else importer.add(accepted, result.bytes, kind)
  }
  return importer.result()
}

/** The record that ends every archive. Only a comment can follow it. */
function findEnd(view: DataView): number | null {
  const last = view.byteLength - 22
  for (let at = last; at >= 0 && at >= last - 0xffff; at--) {
    if (
      view.getUint32(at, true) === 0x06054b50 &&
      at + 22 + view.getUint16(at + 20, true) <= view.byteLength
    ) {
      return at
    }
  }
  return null
}

const isEntry = (view: DataView, at: number) =>
  view.getUint32(at, true) === 0x02014b50

function readEntry(
  zip: Uint8Array,
  view: DataView,
  at: number,
  limit: number
): { entry: ZipEntry; end: number } | null {
  if (at + 46 > limit || !isEntry(view, at)) return null
  const nameEnd = at + 46 + view.getUint16(at + 28, true)
  const extraEnd = nameEnd + view.getUint16(at + 30, true)
  const end = extraEnd + view.getUint16(at + 32, true)
  if (end > limit) return null

  // The flag for UTF-8 is often missing, and what the name is then depends on
  // the computer that made the archive. Valid UTF-8 is hardly ever anything else.
  const name = zip.subarray(at + 46, nameEnd)
  const decoded = decodeUtf8(name)
  return {
    end,
    entry: {
      // Some Windows programs write `\`, which no project path may contain.
      path: (decoded ?? decodeUtf8Lossy(name)).replaceAll("\\", "/"),
      nameIsUtf8: decoded !== null,
      encrypted: (view.getUint16(at + 8, true) & 1) !== 0,
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      packedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      type: (view.getUint32(at + 38, true) >>> 16) & 0xf000,
      offset: view.getUint32(at + 42, true),
      kind: readKind(zip, view, nameEnd, extraEnd),
    },
  }
}

function readKind(
  zip: Uint8Array,
  view: DataView,
  at: number,
  end: number
): RawFile["kind"] {
  while (at + 4 <= end) {
    const next = at + 4 + view.getUint16(at + 2, true)
    if (next <= end && view.getUint16(at, true) === KIND_FIELD) {
      const value = decodeUtf8(zip.subarray(at + 4, next))
      if (value === `${KIND_PREFIX}text`) return "text"
      if (value === `${KIND_PREFIX}binary`) return "binary"
    }
    at = next
  }
  return undefined
}

function findData(
  zip: Uint8Array,
  view: DataView,
  { offset, packedSize }: ZipEntry
): Uint8Array | null {
  if (offset + 30 > zip.length) return null
  if (view.getUint32(offset, true) !== 0x04034b50) return null
  const start =
    offset +
    30 +
    view.getUint16(offset + 26, true) +
    view.getUint16(offset + 28, true)
  const end = start + packedSize
  return end <= zip.length ? zip.subarray(start, end) : null
}

/** Deflate cannot grow data more than this many times. */
const MAX_GROWTH = 1032
/** So this much input gives at most 4 MiB before the next look at the limit. */
const STEP = 4096

type Unpacked =
  /** `size` counts what came out, also when it is of no use. */
  | { bytes: Uint8Array; size: number }
  | { bytes: null; size: number; problem: "damaged" | "too-large" }

function unpack(packed: Uint8Array, entry: ZipEntry, limit: number): Unpacked {
  let size = 0
  let bytes = packed
  if (entry.method === 0) {
    size = packed.length
    if (size > limit) return { bytes: null, size, problem: "too-large" }
  } else {
    const parts: Uint8Array[] = []
    const inflate = new Inflate((part) => {
      parts.push(part)
      size += part.length
    })
    try {
      for (let at = 0; at < packed.length || at === 0; at += STEP) {
        const last = at + STEP >= packed.length
        inflate.push(packed.subarray(at, at + STEP), last)
        if (size > limit) return { bytes: null, size, problem: "too-large" }
      }
    } catch {
      // What the last step unpacked before it failed is unknown but was work.
      size += Math.min(STEP, packed.length) * MAX_GROWTH
      return { bytes: null, size, problem: "damaged" }
    }
    bytes = new Uint8Array(size)
    let at = 0
    for (const part of parts) {
      bytes.set(part, at)
      at += part.length
    }
  }
  return size === entry.size && crc32(bytes) === entry.crc
    ? { bytes, size }
    : { bytes: null, size, problem: "damaged" }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  }
  return value
})

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!
  return (crc ^ 0xffffffff) >>> 0
}
