import {
  hashContent,
  type Bytes,
  type ContentHash,
  type ProjectId,
  type ProjectSnapshot,
  type Requirement,
} from "@unitex/project-model"

import type { Diagnostic } from "./diagnostics.ts"
import type { BuildOptions } from "./driver.ts"

/**
 * Keys for finished builds and for LaTeX auxiliary files.
 *
 * Each is the SHA-256 of a JSON array. JSON quotes every text and brackets every
 * list, so two different inputs never become the same text, whatever characters
 * a path contains. The first two items keep the kinds of key apart, and later
 * versions of this code from this one: raise the number to change the format.
 *
 * Like `hashContent`, they reject on a page served over plain HTTP.
 */
const buildFormat = ["build", 1] as const
const auxiliaryFormat = ["auxiliary", 1] as const

/**
 * Everything that tells one toolchain from another, such as where it runs, its
 * driver's ID and its version, or the digest of an image. A toolchain that the
 * user described also needs its manifest here, since editing the manifest can
 * change what it builds.
 */
export type ToolchainIdentity = readonly string[]

export interface BuildKeyInput {
  project: ProjectSnapshot
  toolchain: ToolchainIdentity
  options: Pick<BuildOptions, "shellEscape">
  /** The day the engine prints for `\today`. See `calendarDate`. */
  date: string
}

/**
 * Names a finished build by what went into it. The order of the files does not
 * matter. `clean` and `timeoutMs` are not part of it, because they do not change
 * a finished build.
 *
 * It does not name the project, so storage that several people share must keep
 * projects apart itself.
 */
export async function buildKey(input: BuildKeyInput): Promise<ContentHash> {
  const { project, toolchain, options, date } = input
  const files = await Promise.all(
    project.files.map(async ({ path, content }) => [
      path,
      content.kind === "binary"
        ? content.hash
        : await hashContent(encode(content.text)),
    ])
  )
  // By code unit. A locale's order would differ between machines.
  files.sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))
  const { requirement } = project
  return hashJson([
    ...buildFormat,
    [...targetOf(requirement), requirement.main],
    toolchain,
    options.shellEscape,
    date,
    files,
  ])
}

/**
 * Names the place for a project's LaTeX auxiliary files. It stays the same
 * while the text changes. Each engine and release gets its own, because one
 * cannot always read what another wrote.
 */
export function auxiliaryKey(input: {
  project: ProjectId
  requirement: Requirement
  toolchain: ToolchainIdentity
}): Promise<ContentHash> {
  const { project, requirement, toolchain } = input
  return hashJson([
    ...auxiliaryFormat,
    project,
    targetOf(requirement),
    toolchain,
  ])
}

/**
 * The day at a moment, as `2026-12-24`, in the time zone of this process or in
 * the one given.
 *
 * TeX and Typst print the local day of the machine they run on, not the day in
 * UTC and not that of the reader. So the key for a build must be made where the
 * engine runs. If that is a container with a zone of its own, name the zone.
 */
export function calendarDate(moment = new Date(), timeZone?: string): string {
  const format = new Intl.DateTimeFormat("en-US", {
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  })
  const parts = Object.fromEntries(
    format.formatToParts(moment).map(({ type, value }) => [type, value])
  )
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** What is kept of a build that has no errors. */
export interface FinishedBuild {
  data: Bytes
  diagnostics: Diagnostic[]
}

/**
 * Storage for finished builds. Only put a build here that ran to its end,
 * without errors, on the text and the day in its key.
 */
export interface BuildCache {
  get(key: ContentHash): Promise<FinishedBuild | null>
  set(key: ContentHash, build: FinishedBuild): Promise<void>
}

/** Keeps the builds that were used last, until the app closes. */
export function createMemoryCache(limit = 10): BuildCache {
  const builds = new Map<ContentHash, FinishedBuild>()
  // Copies, because sending bytes to a worker can empty the sender's.
  const copy = ({ data, diagnostics }: FinishedBuild) => ({
    data: data.slice(),
    diagnostics,
  })
  return {
    async get(key) {
      const build = builds.get(key)
      if (!build) return null
      builds.delete(key)
      builds.set(key, build)
      return copy(build)
    },
    async set(key, build) {
      builds.delete(key)
      builds.set(key, copy(build))
      for (const oldest of builds.keys()) {
        if (builds.size <= limit) break
        builds.delete(oldest)
      }
    },
  }
}

const targetOf = (requirement: Requirement) =>
  requirement.language === "latex"
    ? [requirement.language, requirement.engine, requirement.texlive]
    : [requirement.language, requirement.version]

const encode = (text: string) => new TextEncoder().encode(text)

const hashJson = (value: unknown) => hashContent(encode(JSON.stringify(value)))

// Neither DOM nor Node types here. Both provide this.
declare class TextEncoder {
  encode(text: string): Bytes
}
