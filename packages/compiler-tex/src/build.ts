import type { Exceeded } from "./engine.ts"
import { wholeFile } from "./project-files.ts"
import type { SourceVersion } from "./types.ts"

/** A run that ended, and what it left. */
export interface Finished {
  /** What it wrote, by the path in the project's folder. */
  written: Map<string, Uint8Array>
  /** What it needed of the files that were there before it. */
  read: ReadonlySet<string>
  log: string
  pages: number
  /** It did not get to the end of the document, for this reason. */
  failure: { exceeded: Exceeded | null } | null
  isFatal: boolean
  /** It made no PDF. */
  isDraft: boolean
}

/** A document on its way to the point where nothing changes any more. */
export interface Build {
  /** Auxiliary files for the next run, by their path in the project's folder. */
  inputs: Map<string, SourceVersion>
  last: Finished | null
  /** Nothing that `last` has read is different now. */
  isCurrent: boolean
  /**
   * The files of `inputs` that may be left from an older document. The next
   * complete run takes away those it does not write, as if nothing had ever
   * written them. After a change these are all files.
   */
  before: Set<string>
  /** What was taken away since the last change. It can come back, and then stays. */
  gone: Set<string>
}

export const newBuild = (
  inputs: Iterable<[string, SourceVersion]> = []
): Build => ({
  inputs: new Map(inputs),
  last: null,
  isCurrent: false,
  before: new Set(),
  gone: new Set(),
})

/** To be called when the project has changed. */
export function doubt(build: Build) {
  build.before = new Set(build.inputs.keys())
  build.gone.clear()
}

/** Puts what a run wrote before the next one. True if that will differ. */
export function takeOver(
  { inputs, before, gone }: Build,
  { written, read }: Finished,
  made: ReadonlyMap<string, Uint8Array | null>,
  /** A file of the project, as a run finds it without one of ours. */
  own: (path: string) => SourceVersion | undefined
): boolean {
  const next = new Map<string, Uint8Array | null>([...written, ...made])
  let isDifferent = false
  for (const [path, data] of next) {
    const old = inputs.get(path)
    const now = old ?? own(path)
    if (data === null) {
      if (!old) continue
      inputs.delete(path)
    } else {
      if (now && isEqual(now.bytes, data)) continue
      inputs.set(path, wholeFile(data))
    }
    if (read.has(path)) isDifferent = true
  }
  const left = [...before].filter((path) => !next.has(path))
  before.clear()
  for (const path of left) {
    if (!inputs.delete(path)) continue
    gone.add(path)
    if (!read.has(path)) continue
    isDifferent = true
    // This run may have written files only because of it.
    for (const other of inputs.keys()) if (!gone.has(other)) before.add(other)
  }
  return isDifferent
}

const isEqual = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i])
