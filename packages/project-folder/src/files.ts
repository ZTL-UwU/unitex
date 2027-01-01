import { createHash } from "node:crypto"
import {
  constants,
  linkSync,
  lstatSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  type BigIntStats,
} from "node:fs"
import { lstat, open, type FileHandle } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"

import type { ContentHash } from "@unitex/project-model"

import { idOf, SwappedError, type Place } from "./place.ts"
import { codeOf } from "./problems.ts"

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL } = constants
// Windows does not have these. `open` follows links there, so `read` compares
// the file it opened with the one it looked at.
const { O_NOFOLLOW = 0, O_NONBLOCK = 0 } = constants

/** What is on the disk under a name. */
export type Found =
  | { kind: "absent" }
  /** A link, a folder or a device. */
  | { kind: "blocked" }
  | {
      kind: "file"
      hash: ContentHash
      stamp: string | null
      id: string
      mode: number
    }

export function hashOf(bytes: Uint8Array): ContentHash {
  return createHash("sha256").update(bytes).digest("hex") as ContentHash
}

const content = (stats: BigIntStats) =>
  `${stats.ino}:${stats.size}:${stats.mtimeNs}`

/** Changes whenever the file does. `ctime` cannot be set back by a program. */
const stampOf = (stats: BigIntStats) => `${content(stats)}:${stats.ctimeNs}`

/**
 * The clock of a file moves in steps, 2 seconds long on FAT disks. A file that
 * changed this recently can change again without a new time.
 */
function isRecent(stats: BigIntStats, now: number): boolean {
  const { mtimeMs, ctimeMs } = stats
  const latest = Number(mtimeMs > ctimeMs ? mtimeMs : ctimeMs)
  return now - latest < 3000
}

const lookSync = (path: string) =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false })

/**
 * Reads the file only if its stamp is not `known.stamp`. The stamp in the
 * result is null if the file is so new that its stamp proves nothing yet.
 */
export async function look(
  path: string,
  known?: { hash: ContentHash | null; stamp: string | null }
): Promise<Found> {
  let stats: BigIntStats
  try {
    stats = await lstat(path, { bigint: true })
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { kind: "absent" }
    throw error
  }
  if (!stats.isFile()) return { kind: "blocked" }
  const id = idOf(stats)
  const mode = Number(stats.mode)
  if (known?.hash && known.stamp === stampOf(stats)) {
    return { kind: "file", hash: known.hash, stamp: known.stamp, id, mode }
  }
  const now = Date.now()
  const hash = createHash("sha256")
  const read = await readFile(path, stats, (chunk) => hash.update(chunk))
  if (!read) return { kind: "blocked" }
  return {
    kind: "file",
    hash: hash.digest("hex") as ContentHash,
    stamp: isRecent(stats, now) ? null : stampOf(stats),
    id,
    mode,
  }
}

/** False if another file or a link took the place of the one in `stats`. */
export async function readFile(
  path: string,
  stats: BigIntStats,
  use: (chunk: Buffer) => void
): Promise<boolean> {
  let handle: FileHandle
  try {
    // Without O_NONBLOCK, opening a pipe waits for someone to write to it.
    handle = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  } catch (error) {
    if (codeOf(error) === "ELOOP") return false
    throw error
  }
  try {
    const opened = await handle.stat({ bigint: true })
    if (!opened.isFile() || opened.ino !== stats.ino) return false
    const buffer = Buffer.allocUnsafe(
      Math.min(Number(opened.size) + 1, 1024 * 1024)
    )
    for (;;) {
      const { bytesRead } = await handle.read(buffer)
      if (bytesRead === 0) return true
      use(buffer.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
}

/**
 * Names for our own files. Collaborators cannot make one, because their names
 * may not start with a dot. The token is random and only in our records, so a
 * name that contains it is ours.
 */
export class OwnNames {
  private count = 0
  private readonly token: string

  constructor(token: string) {
    this.token = token
  }

  /** `new` is our content on its way, `old` what was there before it. */
  next(kind: "new" | "old"): string {
    return `.unitex-${this.token}-${kind}-${process.pid}-${this.count++}`
  }

  kindOf(name: string): "new" | "old" | null {
    if (!name.startsWith(`.unitex-${this.token}-`)) return null
    return name.startsWith(`.unitex-${this.token}-new-`) ? "new" : "old"
  }
}

export interface PutOptions {
  names: OwnNames
  /** What the file may contain now. Null if there may be no file. */
  expected: ReadonlySet<ContentHash> | null
  /** Permissions of the file that is replaced. */
  mode?: number
  /** Wait until the disk has the content, so that it survives a power cut. */
  durable: boolean
  /** Hears the `idOf` of our file before it gets its name. */
  ready?: (id: string) => void
}

/**
 * Puts a whole file in place at once, or returns false and changes nothing if
 * something unexpected is there.
 *
 * - **New file:** `link` fails if the name is taken, so there is no gap at all.
 *   Disks without hard links, such as exFAT, have the gap below.
 * - **Replacing:** the old file gets a second name first. Between the last look
 *   at the path and the rename are two system calls without anything between
 *   them. A program that saves by renaming its own file onto the path in that
 *   moment loses it. One that writes into the old file does not, because we look
 *   at that again under its second name and put it back.
 */
export async function put(
  place: Place,
  name: string,
  bytes: Uint8Array,
  { names, expected, mode = 0o666, durable, ready }: PutOptions
): Promise<boolean> {
  const target = place.at(name)
  const freshName = names.next("new")
  const fresh = place.at(freshName)
  const flags = O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW
  place.confirm()
  try {
    // Never executable, and not readable for more people than the old file.
    const handle = await open(fresh, flags, mode & 0o666)
    try {
      // If a link led us elsewhere, the content does not follow.
      const stats = await handle.stat({ bigint: true })
      if (lookSync(fresh)?.ino !== stats.ino) throw new SwappedError(fresh)
      place.confirm()
      await handle.writeFile(bytes)
      if (durable) await handle.sync()
      ready?.(idOf(stats))
    } finally {
      await handle.close()
    }
    return expected === null
      ? await placeNew(place, fresh, target)
      : await replace(place, names, fresh, target, expected)
  } finally {
    discard(place, freshName)
  }
}

async function placeNew(
  place: Place,
  fresh: string,
  target: string
): Promise<boolean> {
  return whileInUse(() => {
    place.confirm()
    try {
      linkSync(fresh, target)
      return true
    } catch (error) {
      if (codeOf(error) === "EEXIST") return false
      // A link on the way, on macOS. It says nothing about hard links.
      if (codeOf(error) === "ELOOP") throw error
    }
    // No hard links here. Whatever else is wrong, the rename reports.
    if (lookSync(target)) return false
    renameSync(fresh, target)
    return true
  })
}

async function replace(
  place: Place,
  names: OwnNames,
  fresh: string,
  target: string,
  expected: ReadonlySet<ContentHash>
): Promise<boolean> {
  const oldName = names.next("old")
  const old = place.at(oldName)
  let linked = true
  try {
    place.confirm()
    linkSync(target, old)
  } catch (error) {
    // With ELOOP, on macOS, it became a link or there is one on the way.
    if (["ENOENT", "ELOOP"].includes(codeOf(error))) return false
    linked = false
  }
  let keepOld = false
  try {
    const watched = linked ? old : target
    const before = lookSync(watched)
    const found = await look(watched)
    if (!before || found.kind !== "file" || !expected.has(found.hash)) {
      return false
    }
    const ours = lookSync(fresh)
    const replaced = await whileInUse(() => {
      place.confirm()
      const now = lookSync(target)
      if (!now || stampOf(now) !== stampOf(before)) return false
      renameSync(fresh, target)
      return true
    })
    if (!replaced || !linked) return replaced

    // Someone who had the old file open can have written into it.
    const after = lookSync(old)
    if (after && content(after) === content(before)) {
      if (!isRecent(after, Date.now())) return true
      const again = await look(old)
      if (again.kind === "file" && again.hash === found.hash) return true
    }
    // Two changes from outside at once: the later one keeps the path, and the
    // other one stays under its second name.
    keepOld = lookSync(target)?.ino !== ours?.ino
    if (!keepOld) {
      await whileInUse(() => {
        place.confirm()
        renameSync(old, target)
      })
    }
    return false
  } finally {
    if (linked && !keepOld) discard(place, oldName)
  }
}

/**
 * Deletes the file, or returns false and leaves it if it is not as expected.
 * It is renamed first and looked at then, so there is no gap.
 */
export async function remove(
  place: Place,
  name: string,
  names: OwnNames,
  expected: ReadonlySet<ContentHash>
): Promise<boolean> {
  const target = place.at(name)
  const old = place.at(names.next("old"))
  await whileInUse(() => {
    place.confirm()
    renameSync(target, old)
  })
  const putBack = () =>
    whileInUse(() => {
      place.confirm()
      if (lookSync(old)?.isFile()) {
        try {
          linkSync(old, target)
          unlinkSync(old)
          return
        } catch (error) {
          // Someone put another file there. The old one keeps its new name.
          if (codeOf(error) === "EEXIST") return
        }
      }
      if (!lookSync(target)) renameSync(old, target)
    })
  try {
    const found = await look(old)
    if (found.kind === "file" && expected.has(found.hash)) {
      await whileInUse(() => {
        place.confirm()
        unlinkSync(old)
      })
      return true
    }
  } catch (error) {
    await putBack()
    throw error
  }
  await putBack()
  return false
}

/**
 * On Windows, virus scanners and indexers open new files for a moment, and
 * nobody can rename them meanwhile.
 */
async function whileInUse<T>(attempt: () => T): Promise<T> {
  for (const pause of [10, 30, 100, 300]) {
    try {
      return attempt()
    } catch (error) {
      const inUse = ["EPERM", "EACCES", "EBUSY"].includes(codeOf(error))
      if (process.platform !== "win32" || !inUse) throw error
    }
    await sleep(pause)
  }
  return attempt()
}

/** Deletes one of our own files. */
export function discard(place: Place, name: string): void {
  try {
    place.confirm()
    unlinkSync(place.at(name))
  } catch {
    // Already renamed. Otherwise the next start finds it.
  }
}

/** Leaves another folder than the one with this `idOf`. Fails if not empty. */
export async function removeEmpty(
  place: Place,
  name: string,
  id: string
): Promise<void> {
  // Windows would delete a link to a folder as if it were one.
  await (await place.enter(name)).close()
  place.confirm()
  const stats = lookSync(place.at(name))
  if (stats && idOf(stats) === id) rmdirSync(place.at(name))
}
