import type { Bytes } from "./bytes.ts"
import { PathIndex } from "./clash.ts"
import { parseProjectPath, type PathProblem, type ProjectPath } from "./path.ts"
import type { NewFile, Project } from "./project.ts"
import type { BlobStore } from "./storage.ts"
import {
  loadContents,
  readContents,
  type BlobProblem,
} from "./take-snapshot.ts"
import { toLineFeeds } from "./text.ts"
import { decodeUtf8, encodeUtf8 } from "./utf8.ts"

/** A file as it is in a folder or an archive. */
export interface RawFile {
  /** Relative, with `/`. On Windows, replace `\` first. */
  path: string
  bytes: Uint8Array
  /**
   * Set on exported files, so that importing them again decides the same way.
   * Leave it out for files from anywhere else.
   */
  kind?: "text" | "binary"
}

export interface ExportedFile extends RawFile {
  path: ProjectPath
  bytes: Bytes
  kind: "text" | "binary"
}

/** A checked file that is not in a project yet. */
export type ImportedFile =
  | { path: ProjectPath; kind: "text"; text: string }
  | { path: ProjectPath; kind: "binary"; bytes: Bytes }

export interface ImportLimits {
  /** Files and folders. More stops the import. */
  entries: number
  /** Bytes in one file. A larger one is skipped. */
  fileBytes: number
  /** Bytes in all files, skipped ones included. More stops the import. */
  totalBytes: number
  /** Bytes in one text file. A larger one is kept as a binary file. */
  textBytes: number
}
const MiB = 1024 * 1024
export const IMPORT_LIMITS: ImportLimits = {
  entries: 5000,
  fileBytes: 50 * MiB,
  totalBytes: 250 * MiB,
  textBytes: 5 * MiB,
}

/** `path` is as found, unchecked. */
export type SkippedFile = { path: string } & (
  | { reason: "path"; problem: PathProblem }
  /** An earlier file has this path, or one that cannot exist beside it. */
  | { reason: "clash"; existing: ProjectPath }
  | {
      /**
       * - `too-large`: over `fileBytes`.
       * - `encrypted`: needs a password.
       * - `link`: a symbolic link or a device, which could point anywhere.
       * - `compression`: a method other than store and deflate.
       * - `damaged`: does not match its checksum, or cannot be unpacked.
       * - `name-encoding`: the name is not UTF-8, so it would be a guess.
       * - `system-file`: `.DS_Store`, or in `__MACOSX`.
       */
      reason:
        | "too-large"
        | "encrypted"
        | "link"
        | "compression"
        | "damaged"
        | "name-encoding"
        | "system-file"
    }
)

/** A file imported unchanged as binary, though its name suggests text. */
export interface KeptAsBinary {
  path: ProjectPath
  /** `nul`: it has a zero byte, which text files do not. */
  reason: "not-utf8" | "nul" | "too-large"
}

export type ImportResult =
  | {
      ok: true
      files: ImportedFile[]
      skipped: SkippedFile[]
      keptAsBinary: KeptAsBinary[]
    }
  | {
      ok: false
      problem:
        | "too-many-entries"
        | "too-large"
        /** The rest is only for archives. */
        | "not-a-zip"
        | "damaged"
        /** Zip64, or split into several files. */
        | "unsupported"
    }

/**
 * Types that are never text, even when all their bytes happen to be valid
 * UTF-8. A PDF or EPS file can be, and changing its line endings breaks it.
 */
const binaryTypes = new Set(
  (
    "pdf ps eps png jpg jpeg jp2 gif webp avif heic bmp tif tiff ico " +
    "ttf otf ttc woff woff2 pfb pfm tfm vf pk gf " +
    "zip gz bz2 xz zst 7z rar tar doc docx xls xlsx ppt pptx odt ods odp " +
    "mp3 mp4 m4a mov avi webm wav ogg wasm npy cbor"
  ).split(" ")
)

/** Collects files for a project. Internal: `importFiles` and `importZip`. */
export class Importer {
  readonly files: ImportedFile[] = []
  readonly skipped: SkippedFile[] = []
  readonly keptAsBinary: KeptAsBinary[] = []
  private readonly limits: ImportLimits
  private readonly index = new PathIndex()

  constructor(limits: ImportLimits) {
    this.limits = limits
  }

  /** The path to add the file under, or null if it was skipped. */
  accept(path: string, kind?: RawFile["kind"]): ProjectPath | null {
    if (!kind && /^__MACOSX\/|(^|\/)\.DS_Store$/.test(path)) {
      this.skipped.push({ path, reason: "system-file" })
      return null
    }
    const parsed = parseProjectPath(path)
    if (!parsed.ok) {
      this.skipped.push({ path, reason: "path", problem: parsed.problem })
      return null
    }
    const existing = this.index.findClash(parsed.path)
    if (existing !== null) {
      this.skipped.push({ path, reason: "clash", existing })
      return null
    }
    return parsed.path
  }

  /** Decides between text and binary: see `importFiles`. */
  add(path: ProjectPath, bytes: Uint8Array, kind?: RawFile["kind"]): void {
    this.index.add(path)
    const text = this.readText(path, bytes, kind)
    if (text !== null) this.files.push({ path, kind: "text", text })
    // A copy, because the bytes can be a small part of a large archive.
    else this.files.push({ path, kind: "binary", bytes: new Uint8Array(bytes) })
  }

  private readText(
    path: ProjectPath,
    bytes: Uint8Array,
    kind: RawFile["kind"]
  ): string | null {
    if (kind === "binary") return null
    if (kind === "text") {
      const text = decodeUtf8(bytes)
      if (text !== null) return toLineFeeds(text)
    }
    const type = /[^/]\.([^./]+)$/.exec(path)?.[1]?.toLowerCase()
    if (type !== undefined && binaryTypes.has(type)) return null

    const keep = (reason: KeptAsBinary["reason"]) => {
      this.keptAsBinary.push({ path, reason })
      return null
    }
    if (bytes.length > this.limits.textBytes) return keep("too-large")
    const text = decodeUtf8(bytes)
    if (text === null) return keep("not-utf8")
    if (text.includes("\0")) return keep("nul")
    return toLineFeeds(text.replace(/^\ufeff/, ""))
  }

  result(): ImportResult {
    const { files, skipped, keptAsBinary } = this
    return { ok: true, files, skipped, keptAsBinary }
  }
}

/**
 * Checks files from a folder. The caller reads the disk and does not follow
 * links. It can pass a generator, which is not asked for more once a limit is
 * reached.
 *
 * A file becomes text if its type is not on a list of binary ones, it is at
 * most `textBytes` long, and it is valid UTF-8 without zero bytes. Text loses a
 * byte order mark at its start and gets LF line endings. Everything else keeps
 * its exact bytes. So a `.tex` file in Latin-1 or UTF-16 is not damaged but
 * becomes a binary file, listed in `keptAsBinary`.
 */
export async function importFiles(
  files: Iterable<RawFile> | AsyncIterable<RawFile>,
  limits: ImportLimits = IMPORT_LIMITS
): Promise<ImportResult> {
  const importer = new Importer(limits)
  let entries = 0
  let total = 0
  for await (const { path, bytes, kind } of files) {
    if (++entries > limits.entries) {
      return { ok: false, problem: "too-many-entries" }
    }
    total += bytes.length
    if (total > limits.totalBytes) return { ok: false, problem: "too-large" }
    const accepted = importer.accept(path, kind)
    if (accepted === null) continue
    if (bytes.length > limits.fileBytes) {
      importer.skipped.push({ path, reason: "too-large" })
    } else importer.add(accepted, bytes, kind)
  }
  return importer.result()
}

/** Stores the binary files, which `createProject` and `addFiles` refer to. */
export async function storeImported(
  files: readonly ImportedFile[],
  blobs: BlobStore
): Promise<NewFile[]> {
  const stored: NewFile[] = []
  for (const file of files) {
    if (file.kind === "text") {
      stored.push({ path: file.path, text: file.text })
    } else {
      const { path, bytes } = file
      const hash = await blobs.put(bytes)
      stored.push({ path, blob: { hash, size: bytes.length } })
    }
  }
  return stored
}

/**
 * Every file as bytes, at the moment of this call. Files whose content could
 * not be read are only in `problems`. Importing the result gives the same files
 * again. A carriage return that got into a text is exported, and then becomes a
 * line feed.
 */
export async function exportFiles(
  project: Project,
  blobs: BlobStore
): Promise<{ files: ExportedFile[]; problems: BlobProblem[] }> {
  const loaded = await loadContents(readContents(project), blobs)
  const files = loaded.files.map(({ path, content }): ExportedFile => ({
    path,
    kind: content.kind,
    bytes: content.kind === "text" ? encodeUtf8(content.text) : content.bytes,
  }))
  return { files, problems: loaded.problems }
}
