import { createHash } from "node:crypto"
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { exportZip } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import {
  downloadTexlab,
  texlabProgram,
  type Release,
} from "./texlab-download.ts"
import { findTexlab } from "./texlab.ts"

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "unitex-download-"))
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const program = Buffer.from("\0the program\xff", "latin1")

/** An archive with one file, as `tar` writes it. */
function tar(name = "texlab", type = "0") {
  const header = Buffer.alloc(512)
  header.write(name)
  header.write(program.length.toString(8).padStart(11, "0"), 124)
  header.write(type, 156)
  return gzipSync(Buffer.concat([header, program, Buffer.alloc(1536)]))
}
const zip = (path: string) =>
  Buffer.from(
    exportZip([
      { path: path as never, kind: "binary", bytes: new Uint8Array(program) },
    ])
  )

const releaseOf = (archive: Buffer, file = "texlab.tar.gz"): Release => ({
  file,
  size: archive.length,
  sha256: createHash("sha256").update(archive).digest("hex"),
})

const files = () => readdirSync(folder, { recursive: true })

function download(
  archive: Buffer,
  {
    release = releaseOf(archive),
    respond = async () => new Response(new Uint8Array(archive)),
    signal = new AbortController().signal,
  }: {
    release?: Release
    respond?: (address: string, init: RequestInit) => Promise<Response>
    signal?: AbortSignal
  } = {}
) {
  return downloadTexlab({ folder, release, fetch: respond, signal })
}

test("stores the program where the app looks for it", async () => {
  const fetch = vi.fn(async () => new Response(new Uint8Array(tar())))
  expect(await download(tar(), { respond: fetch })).toBe("done")
  expect(fetch).toHaveBeenCalledWith(
    "https://github.com/latex-lsp/texlab/releases/download/v5.26.0/texlab.tar.gz",
    expect.objectContaining({ credentials: "omit" })
  )
  const path = texlabProgram(folder)
  expect(readFileSync(path)).toEqual(program)
  expect(files()).toHaveLength(2)
  if (process.platform !== "win32") {
    expect(statSync(path).mode & 0o777).toBe(0o755)
  }
  expect(await findTexlab(folder, [])).toEqual({
    program: path,
    origin: "downloaded",
  })
  // Again, over the one that is there.
  expect(await download(tar())).toBe("done")
  expect(files()).toHaveLength(2)

  const archive = zip("texlab.exe")
  const release = releaseOf(archive, "texlab.zip")
  expect(await download(archive, { release })).toBe("done")
  expect(readFileSync(path)).toEqual(program)
})

test("keeps nothing that is not the release", async () => {
  const archive = tar()
  const changed = Buffer.from(archive)
  changed[20]! ^= 1
  const longer = Buffer.concat([archive, Buffer.from("x")])
  for (const other of [changed, longer, archive.subarray(1)]) {
    const release = releaseOf(archive)
    expect(await download(other, { release })).toBe("damaged")
    expect(files()).toEqual([])
  }
})

test("takes no other file out of the archive", async () => {
  for (const archive of [
    tar("../texlab"),
    tar("/bin/texlab"),
    tar("texlab", "2"),
    gzipSync("short"),
    Buffer.from("not an archive"),
  ]) {
    expect(await download(archive)).toBe("failed")
    expect(
      files().filter((name) => statSync(join(folder, `${name}`)).isFile())
    ).toEqual([])
  }
  const archive = zip("other.exe")
  const release = releaseOf(archive, "texlab.zip")
  expect(await download(archive, { release })).toBe("failed")
})

test("says so when it cannot be stored", async () => {
  writeFileSync(join(folder, "file"), "")
  const archive = tar()
  const result = await downloadTexlab({
    folder: join(folder, "file"),
    release: releaseOf(archive),
    fetch: async () => new Response(new Uint8Array(archive)),
    signal: new AbortController().signal,
  })
  expect(result).toBe("failed")
})

test("stops when it is cancelled, and says when it is offline", async () => {
  const archive = tar()
  const cancel = new AbortController()
  let sent = 0
  const respond = async (_: string, { signal }: RequestInit) =>
    new Response(
      new ReadableStream({
        start: (controller) =>
          signal!.addEventListener("abort", () =>
            controller.error(signal!.reason)
          ),
        pull(controller) {
          if (sent++ > 0) return
          controller.enqueue(new Uint8Array(archive.subarray(0, 50)))
        },
      })
    )
  const result = download(archive, { respond, signal: cancel.signal })
  await vi.waitFor(() => expect(sent).toBeGreaterThan(0))
  cancel.abort()
  expect(await result).toBe("cancelled")

  const offline = async () => Promise.reject(new TypeError("Failed to fetch"))
  expect(await download(archive, { respond: offline })).toBe("offline")
  const missing = async () => new Response(null, { status: 404 })
  expect(await download(archive, { respond: missing })).toBe("offline")
  expect(files()).toEqual([])
})
