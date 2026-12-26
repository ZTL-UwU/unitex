import type { FileNode, Store } from "./store.ts"

/** A file on its way to the other worker. */
export interface SentFile {
  path: string
  mtime: number
  /** Null for another name of the file at `from`, which the other one has. */
  data: Uint8Array | null
  from?: string
}
export interface Changes {
  files: SentFile[]
  gone: string[]
}

/** Which version of each file the other worker has, by path. */
export type Known = Map<string, number>

/** What documents and TeX can change. The rest is the same in both workers. */
const shared = ["/w", "/var/lib/texmf"]

function* written(store: Store): Generator<[string, FileNode]> {
  for (const folder of shared) {
    for (const entry of store.files(folder)) {
      if (entry[1].from !== entry[0]) yield entry
    }
  }
}

/**
 * What the other worker does not know. Afterwards, it does. With more than `max`
 * bytes, the largest files are `cut`, and stay here.
 */
export function changesFor(
  known: Known,
  store: Store,
  max = Infinity
): Changes & { cut: string[] } {
  const now = new Map(written(store))
  const files: SentFile[] = []
  // A file with several names goes only once.
  const names = new Map<FileNode, string>()
  const changed = [...now].filter(
    ([path, { stamp }]) => known.get(path) !== stamp
  )
  let total = changed.reduce((sum, [, { size }]) => sum + size, 0)
  const cut: string[] = []
  if (total > max) changed.sort(([, a], [, b]) => b.size - a.size)
  for (const [path, file] of changed) {
    if (total > max) {
      total -= file.size
      cut.push(path)
      continue
    }
    known.set(path, file.stamp)
    const { mtime } = file
    const from = file.from ?? names.get(file)
    if (from === undefined) {
      names.set(file, path)
      files.push({ path, mtime, data: store.copy(file) })
    } else {
      files.push({ path, mtime, data: null, from })
    }
  }
  const gone = [...known.keys()].filter((path) => !now.has(path))
  for (const path of gone) known.delete(path)
  return { files, gone, cut }
}

/** Puts files where the other worker has them, and notes that it does. */
export function applyChanges(
  known: Known,
  store: Store,
  { files, gone }: Changes
) {
  for (const path of gone) {
    store.removePath(path)
    known.delete(path)
  }
  for (const { path, mtime, data, from } of files) {
    let file = store.find(path)
    if (data) {
      // Its other names keep the old text.
      if (file && !file.kids && file.links > 1) store.removePath(path)
      file = store.put(path, data)
      file.mtime = mtime
    } else if (from !== undefined && from !== path) {
      const other = store.find(from)
      if (!other || other.kids) continue
      store.removePath(path)
      store.link(other, path)
      file = other
    }
    if (file && !file.kids) known.set(path, file.stamp)
  }
}

/** To move them to the other worker instead of copying them again. */
export const buffersOf = ({ files }: Changes): ArrayBuffer[] =>
  files.flatMap(({ data }) => (data ? [data.buffer as ArrayBuffer] : []))
