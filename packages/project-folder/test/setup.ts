import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import {
  projectPath,
  type Bytes,
  type FileChange,
  type ProjectPath,
  type SnapshotFile,
} from "@unitex/project-model"
import { hashContent } from "@unitex/project-model"
import { afterEach, expect } from "vitest"

import {
  openProjectFolder,
  type OpenOptions,
  type ProjectFolder,
  type WriteReport,
} from "../src/index.ts"

const cleanUps: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp()
})
export const later = (cleanUp: () => Promise<void> | void) =>
  void cleanUps.push(cleanUp)

export interface Disk {
  /** The project's folder. */
  folder: string
  records: string
  /** Beside the folder. Nothing may ever be written here. */
  outside: string
}

export function makeDisk(): Disk {
  const base = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "unitex-folder-"))
  )
  later(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }))
  const disk = {
    folder: path.join(base, "paper"),
    records: path.join(base, "records"),
    outside: path.join(base, "outside"),
  }
  mkdirSync(disk.folder)
  mkdirSync(disk.outside)
  return disk
}

export async function openFolder(
  disk: Disk,
  options: Partial<OpenOptions> = {}
): Promise<ProjectFolder> {
  const result = await openProjectFolder({
    folder: disk.folder,
    records: disk.records,
    project: "one",
    ...options,
  })
  if (!result.ok) throw new Error(result.problem)
  later(() => result.folder.close())
  return result.folder
}

export const text = (path: string, text: string): SnapshotFile => ({
  path: projectPath(path),
  content: { kind: "text", text },
})
export async function binary(
  path: string,
  bytes: Uint8Array
): Promise<SnapshotFile> {
  const copy: Bytes = new Uint8Array(bytes)
  const hash = await hashContent(copy)
  return {
    path: projectPath(path),
    content: { kind: "binary", hash, bytes: copy },
  }
}
export const project = (files: Record<string, string>): SnapshotFile[] =>
  Object.entries(files).map(([path, content]) => text(path, content))

export const writes = (path: string, content: string): FileChange => ({
  type: "write",
  ...text(path, content),
})
export const deletes = (path: string): FileChange => ({
  type: "delete",
  path: projectPath(path),
})

export const clean = { ok: true, conflicts: [], skipped: [], failed: [] }

/** A path that `parseProjectPath` would refuse, as from a damaged message. */
export const forged = (path: string) => path as ProjectPath

/** Every file and folder, sorted, folders with a `/` at the end. */
export function listing(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const full = path.join(entry.parentPath, entry.name)
      const name = path.relative(folder, full).split(path.sep).join("/")
      return entry.isDirectory() ? `${name}/` : name
    })
    .sort()
}

export async function report(
  result: ReturnType<ProjectFolder["write"]>
): Promise<WriteReport> {
  const done = await result
  expect(done.ok).toBe(true)
  return done as WriteReport
}
