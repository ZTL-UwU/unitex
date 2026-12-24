import { vi } from "vitest"
import * as Y from "yjs"

import {
  createProject,
  parseProjectPath,
  pathClashKey,
  type ContentHash,
  type FileId,
  type NewFile,
  type Project,
  type ProjectView,
  type Target,
} from "../src/index.ts"

export const latex = {
  language: "latex",
  engine: "pdflatex",
  texlive: "2026",
} as const satisfies Target
export const typst: Target = { language: "typst", version: "0.14.2" }
export const hash = (digit: string) => digit.repeat(64) as ContentHash
export const id = (digit: string) =>
  `${digit.repeat(8)}-0000-4000-8000-000000000000` as FileId

/** A project with `main.tex` and these text files, each holding its path. */
export function projectWith(...files: (string | NewFile)[]): Project {
  const result = createProject({
    target: latex,
    main: "main.tex",
    files: [
      { path: "main.tex", text: "Hello" },
      ...files.map((file) =>
        typeof file === "string" ? { path: file, text: file } : file
      ),
    ],
  })
  if (!result.ok) throw new Error(JSON.stringify(result.problem))
  return result.project
}

/** Another client's copy. */
export function copyDoc(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

/** Brings both to the same state. */
export function sync(a: Y.Doc, b: Y.Doc): void {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, fromA)
  Y.applyUpdate(a, fromB)
}

export const paths = (project: Project) =>
  project.view.files.map((file) => file.path as string)

export function idOf(project: Project, path: string): FileId {
  const file = project.fileAt(path)
  if (!file) throw new Error(`No ${path} in ${paths(project).join(", ")}`)
  return file.id
}

/** A view as plain data, to compare between clients. */
export function plainView(project: Project) {
  const { target, main, files, problems } = project.view
  return {
    target,
    main: main?.id ?? null,
    files: files.map((file) => ({
      id: file.id,
      path: file.path,
      content: file.kind === "text" ? project.textOf(file.id) : file.blob,
    })),
    problems,
  }
}

/** Throws unless every path is allowed and none clash, checked from scratch. */
export function checkPaths({ files }: ProjectView): void {
  const keys = new Set<string>()
  for (const { path } of files) {
    const parsed = parseProjectPath(path)
    if (!parsed.ok || parsed.path !== path) throw new Error(`Bad path ${path}`)
    const key = pathClashKey(path)
    if (keys.has(key)) throw new Error(`${path} is there twice`)
    keys.add(key)
  }
  for (const key of keys) {
    for (const other of keys) {
      if (other.startsWith(`${key}/`)) {
        throw new Error(`${key} is a file and a folder`)
      }
    }
  }
}

/** Small and fast, and the same for the same seed. */
export class Random {
  private state: number
  constructor(seed: number) {
    this.state = seed
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
  }
  below(end: number): number {
    return Math.floor(this.next() * end)
  }
  pick<T>(from: readonly T[]): T {
    return from[this.below(from.length)]!
  }
  chance(probability: number): boolean {
    return this.next() < probability
  }
  uuid(): FileId {
    const hex = Array.from({ length: 32 }, () => this.below(16).toString(16))
    return hex
      .join("")
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") as FileId
  }
}

/** File IDs decide clashes, so a repeatable run needs repeatable IDs. */
export function seedIds(random: Random): void {
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => random.uuid())
}

// Neither DOM nor Node types here. Both provide this.
declare const crypto: { randomUUID(): string }
