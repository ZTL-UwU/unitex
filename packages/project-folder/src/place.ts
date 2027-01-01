import {
  constants,
  existsSync,
  lstatSync,
  statSync,
  type BigIntStats,
} from "node:fs"
import { lstat, mkdir, open, type FileHandle } from "node:fs/promises"
import path from "node:path"

import { codeOf } from "./problems.ts"

const { O_RDONLY, O_RDWR, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW } = constants
// Documented, but missing in the types.
const { UV_FS_O_TEMPORARY } = constants as unknown as {
  UV_FS_O_TEMPORARY: number
}

/** What stays the same while a file or folder is renamed. */
interface Identity {
  dev: bigint
  ino: bigint
}
/** Folders from the outermost to this one. */
type Way = readonly { path: string; identity: Identity }[]

/**
 * Tells a file or folder from a later one at the same path. The time is there
 * because some disks give the number of a deleted one to the next.
 */
export const idOf = (stats: BigIntStats) => `${stats.ino}:${stats.birthtimeNs}`

const same = (a: Identity, b: Identity) => a.ino === b.ino && a.dev === b.dev

/** A link, a file or another disk is where a folder should be. */
export class BlockedError extends Error {}

/** A folder was exchanged while we worked in it. Nothing was written. */
export class SwappedError extends Error {}

/**
 * In front of an absolute path, makes macOS refuse a link anywhere on the way,
 * with ELOOP. The last name may be one, for calls that do not follow it. In
 * newer versions, a path of 256 bytes or more can lose this if the system has to
 * look a `/.vol` path up again, because the folder moved meanwhile. Since macOS
 * 15.2. Before that, a link that appears during a call is followed.
 * https://github.com/apple-oss-distributions/xnu/blob/xnu-11215.61.5/bsd/vfs/vfs_lookup.c
 */
const noLinks =
  process.platform === "darwin" && existsSync("/.nofollow/usr")
    ? "/.nofollow"
    : ""

/**
 * A folder that stays the same one, even if someone moves it and puts a link in
 * its place. Paths alone do not have that: the system follows every link in
 * them again on each call. Node has no `openat`, but the systems have a path
 * for a folder that is already open or known:
 *
 * - Linux: `/proc/self/fd/<descriptor>`
 * - macOS: `/.vol/<device>/<inode>`, on its own disk formats. The system first
 *   turns it into the ordinary path and then follows that, in the same call. So
 *   it can still lead elsewhere if a folder is exchanged between the two, and
 *   `noLinks` is there to refuse links.
 *
 * Where neither works, `at` uses the ordinary path, and `confirm` compares every
 * folder on it with the one that was entered. Windows never has more than that,
 * but does not rename a folder while a file somewhere in it is open. `hold`
 * uses this. docs/ARCHITECTURE.md lists what remains on each system. Links that
 * are already there are refused everywhere.
 */
export class Place {
  readonly identity: Identity
  private readonly base: string
  private readonly handle: FileHandle | null
  /** The way here, or null if `base` always leads to this folder. */
  private readonly way: Way | null
  private readonly fixed: boolean

  private constructor(
    identity: Identity,
    base: string,
    handle: FileHandle | null,
    way: Way | null,
    fixed: boolean
  ) {
    this.identity = identity
    this.base = base
    this.handle = handle
    this.way = way
    this.fixed = fixed
  }

  /**
   * `folder` has no links in it. `fixed: false` uses ordinary paths, as on
   * Windows. For tests.
   */
  static root(folder: string, { fixed = true } = {}): Promise<Place> {
    return Place.open(noLinks + folder, [], fixed)
  }

  private static async open(
    folder: string,
    way: Way,
    fixed: boolean,
    fixedDev?: bigint
  ): Promise<Place> {
    const ordinary = async (handle: FileHandle | null) => {
      const stats = await lstat(folder, { bigint: true })
      if (!stats.isDirectory()) throw new BlockedError(folder)
      const identity = { dev: stats.dev, ino: stats.ino }
      const all = [...way, { path: folder, identity }]
      return new Place(identity, folder, handle, all, fixed)
    }
    if (process.platform === "win32") return ordinary(null)

    const handle = await open(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    try {
      const { dev, ino } = await handle.stat({ bigint: true })
      const base =
        process.platform === "linux"
          ? `/proc/self/fd/${handle.fd}`
          : `${noLinks}/.vol/${dev}/${ino}`
      if (fixed && leadsTo(base, { dev, ino })) {
        return new Place({ dev, ino }, base, handle, null, fixed)
      }
      // Once the parent on this disk was fixed, do not fall back to a path
      // whose names can be swapped: on macOS, `/.vol` can fail mid-rename.
      if (fixedDev === dev) throw new SwappedError(folder)
      const place = await ordinary(handle)
      if (!same(place.identity, { dev, ino })) throw new SwappedError(folder)
      return place
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  /** The path of something directly in this folder. */
  at(name: string): string {
    // Paths are checked long before. This is the last place that could matter.
    if (name === "" || name === ".." || /[/\\]/.test(name)) {
      throw new Error(`Not a name: ${JSON.stringify(name)}`)
    }
    return path.join(this.base, name)
  }

  /** Never follows a link. Fails with ENOENT if there is nothing. */
  async enter(name: string): Promise<Place> {
    let inner: Place
    try {
      inner = await Place.open(
        this.at(name),
        this.way ?? [],
        this.fixed,
        this.way === null ? this.identity.dev : undefined
      )
    } catch (error) {
      if (["ENOTDIR", "ELOOP"].includes(codeOf(error))) {
        throw new BlockedError(name)
      }
      throw error
    }
    // Windows does not always show a mounted disk as a link.
    if (inner.identity.dev !== this.identity.dev) {
      await inner.close()
      throw new BlockedError(name)
    }
    return inner
  }

  /** Gives the new folder's `idOf`, or null if something is there already. */
  async make(name: string): Promise<string | null> {
    this.confirm()
    try {
      await mkdir(this.at(name))
    } catch (error) {
      if (codeOf(error) === "EEXIST") return null
      throw error
    }
    return idOf(await lstat(this.at(name), { bigint: true }))
  }

  /**
   * On Windows, keeps this folder and all around it from being renamed until
   * the returned function is called. Does nothing elsewhere.
   */
  async hold(name: string): Promise<() => Promise<void>> {
    if (process.platform !== "win32") return async () => {}
    this.confirm()
    const file = this.at(name)
    // Windows deletes it with the last handle, wherever it is, even if we crash.
    const handle = await open(
      file,
      O_RDWR | O_CREAT | O_EXCL | UV_FS_O_TEMPORARY
    )
    try {
      const { ino } = await handle.stat({ bigint: true })
      // If a link led the file elsewhere, it holds nothing here. One round
      // could miss that if the folder is exchanged between the two calls.
      for (let round = 0; round < 10; round++) {
        const there = lstatSync(file, { bigint: true, throwIfNoEntry: false })
        if (there?.ino !== ino) throw new SwappedError(file)
        this.confirm()
      }
    } catch (error) {
      await handle.close()
      throw error
    }
    return () => handle.close()
  }

  /** Fails if `at` could lead elsewhere. Synchronous, to be right before use. */
  confirm(): void {
    for (const { path, identity } of this.way ?? []) {
      const stats = lstatSync(path, { bigint: true, throwIfNoEntry: false })
      if (!stats?.isDirectory() || !same(stats, identity)) {
        throw new SwappedError(path)
      }
    }
  }

  async close(): Promise<void> {
    await this.handle?.close()
  }
}

function leadsTo(base: string, identity: Identity): boolean {
  try {
    return same(statSync(base, { bigint: true }), identity)
  } catch {
    return false
  }
}
