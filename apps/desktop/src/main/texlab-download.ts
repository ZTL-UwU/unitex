import { createHash, randomUUID } from "node:crypto"
import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { gunzipSync } from "node:zlib"
import { importZip } from "@unitex/project-model"

import type { Output } from "../messages.ts"

/**
 * The official release. After an update, take the new sizes and checksums from
 * its page, compare them with the files, and read `texlab.ts`.
 */
const version = "5.26.0"
const address = `https://github.com/latex-lsp/texlab/releases/download/v${version}/`

export interface Release {
  file: string
  size: number
  sha256: string
}

const releases: Record<string, Release> = {
  "linux-x64": {
    file: "texlab-x86_64-linux.tar.gz",
    size: 10439323,
    sha256: "8697bd5e479d4584b14b7eed5c320c80ec4e1d91ebefbb6801e6bf38e9971300",
  },
  "linux-arm64": {
    file: "texlab-aarch64-linux.tar.gz",
    size: 10383190,
    sha256: "a85cdfcd22454b8d8550f4b0f0620c45ab51760f302fac7a12bc18a890f70f8c",
  },
  "darwin-x64": {
    file: "texlab-x86_64-macos.tar.gz",
    size: 10253264,
    sha256: "6091611f756b28e1a57612b130c196df4b0bb6e22dde5cf5d890578513397daf",
  },
  "darwin-arm64": {
    file: "texlab-aarch64-macos.tar.gz",
    size: 10154621,
    sha256: "af7972ffd230711ba04ada9b69cc32ce9111d9196ba69538062872faefdbee56",
  },
  "win32-x64": {
    file: "texlab-x86_64-windows.zip",
    size: 9997967,
    sha256: "cb028d44c3d2b85d36a2ed52d41a0ff43a341b1f04c500c56c4524c4eb72b316",
  },
  "win32-arm64": {
    file: "texlab-aarch64-windows.zip",
    size: 9853223,
    sha256: "99b215e9a44169eb8d786c33484b963055e1c3dd40f68e14fcc47ae1c84e92c1",
  },
}

/** Undefined if there is none for this computer. */
export const texlabRelease: Release | undefined =
  releases[`${process.platform}-${process.arch}`]

const programName = process.platform === "win32" ? "texlab.exe" : "texlab"

/** Where a downloaded one is. Another version is another file. */
export const texlabProgram = (folder: string): string =>
  join(folder, version, programName)

/** Larger than any of them unpacked. */
const maxProgramBytes = 100_000_000

type Result = Output<"downloadTexlab">

/**
 * Downloads TexLab into `folder`. Nothing is written before the checksum is
 * right, and no program is there before it is complete.
 */
export async function downloadTexlab({
  folder,
  release,
  fetch,
  signal,
}: {
  folder: string
  release: Release
  fetch: (address: string, init: RequestInit) => Promise<Response>
  signal: AbortSignal
}): Promise<Result> {
  let archive: Buffer | null
  try {
    archive = await read(
      await fetch(address + release.file, { signal, credentials: "omit" }),
      release.size
    )
    signal.throwIfAborted()
  } catch (error) {
    if (signal.aborted) return "cancelled"
    console.warn("TexLab could not be downloaded:", error)
    return "offline"
  }
  if (!archive || sha256(archive) !== release.sha256) return "damaged"

  const target = texlabProgram(folder)
  const part = `${target}.${randomUUID()}`
  try {
    const program = unpack(archive, release.file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(part, program, { mode: 0o755, flag: "wx" })
    if (signal.aborted) return "cancelled"
    await rename(part, target)
    return "done"
  } catch (error) {
    console.warn("TexLab could not be stored:", error)
    return "failed"
  } finally {
    await rm(part, { force: true }).catch(() => {})
  }
}

const sha256 = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex")

/** Null if it is not exactly this long. Reads no more than that. */
async function read(response: Response, size: number): Promise<Buffer | null> {
  if (!response.ok) throw new Error(`Status ${response.status}`)
  const chunks: Uint8Array[] = []
  let length = 0
  for await (const chunk of response.body ?? []) {
    length += chunk.length
    if (length > size) return null
    chunks.push(chunk)
  }
  return length === size ? Buffer.concat(chunks) : null
}

/** Takes the one file that we want. Names in the archive become no paths. */
function unpack(archive: Buffer, file: string): Uint8Array {
  if (file.endsWith(".zip")) {
    const limit = maxProgramBytes
    const zip = importZip(archive, {
      entries: 10,
      fileBytes: limit,
      textBytes: 0,
      totalBytes: limit,
    })
    const found = zip.ok && zip.files.find(({ path }) => path === "texlab.exe")
    if (found && found.kind === "binary") return found.bytes
  } else {
    // The program is the first file, behind a header of 512 bytes.
    const tar = gunzipSync(archive, { maxOutputLength: maxProgramBytes })
    const field = (from: number, length: number) =>
      tar.toString("latin1", from, from + length).replace(/[\0 ].*$/s, "")
    const size = parseInt(field(124, 12), 8)
    const isFile = field(156, 1) === "0"
    if (field(0, 100) === "texlab" && isFile && 512 + size <= tar.length) {
      return tar.subarray(512, 512 + size)
    }
  }
  throw new Error(`${file} has no program where we expect it`)
}
