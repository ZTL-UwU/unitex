import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vitest"

import { parseProjectPath } from "../packages/project-model/src/path.ts"
import { requirementSchema } from "../packages/project-model/src/requirement.ts"

type SampleDiagnostic = {
  severity: "error" | "warning" | "info"
  path: string
  line: number
  message: string
}

type SampleEntry = {
  id: string
  folder: string
  description: string
  requirement: unknown
  needs: {
    programs: string[]
    packages: string[]
    fonts: string[]
  }
  expect: "ok" | "error"
  pages?: number
  diagnostics: SampleDiagnostic[]
  verified: boolean
}

type SampleManifest = {
  samples: SampleEntry[]
}

const root = new URL("..", import.meta.url).pathname
const samplesDir = join(root, "samples")
const manifest = JSON.parse(
  readFileSync(join(samplesDir, "manifest.json"), "utf8")
) as SampleManifest

function listFiles(dir: string, prefix = ""): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...listFiles(full, rel))
    } else if (entry.isFile()) {
      results.push(rel)
    }
  }
  return results
}

function totalBytes(dir: string): number {
  let bytes = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      bytes += totalBytes(full)
    } else if (entry.isFile()) {
      bytes += statSync(full).size
    }
  }
  return bytes
}

test("manifest lists every sample folder with unique ids", () => {
  expect(manifest.samples.length).toBeGreaterThan(0)

  const ids = manifest.samples.map((sample) => sample.id)
  expect(new Set(ids).size).toBe(ids.length)

  const manifestFolders = manifest.samples.map((sample) => sample.folder).sort()
  expect(new Set(manifestFolders).size).toBe(manifestFolders.length)

  const actualFolders = readdirSync(samplesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  expect(actualFolders).toEqual(manifestFolders)
})

test("samples folder stays under 1 MB", () => {
  expect(totalBytes(samplesDir)).toBeLessThan(1_048_576)
})

describe.each(manifest.samples)("$id", (sample) => {
  const folderPath = join(samplesDir, sample.folder)

  test("has a valid requirement and metadata", () => {
    const parsed = requirementSchema.safeParse(sample.requirement)
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)

    expect(["ok", "error"]).toContain(sample.expect)
    expect(typeof sample.verified).toBe("boolean")
    expect(Array.isArray(sample.needs.programs)).toBe(true)
    expect(Array.isArray(sample.needs.packages)).toBe(true)
    expect(Array.isArray(sample.needs.fonts)).toBe(true)

    if (sample.expect === "ok") {
      expect(Number.isInteger(sample.pages)).toBe(true)
      expect(sample.pages).toBeGreaterThanOrEqual(1)
    }
  })

  test("all files exist and have valid project paths", () => {
    expect(existsSync(folderPath)).toBe(true)

    const req = requirementSchema.parse(sample.requirement)
    expect(parseProjectPath(req.main).ok).toBe(true)
    expect(existsSync(join(folderPath, req.main))).toBe(true)

    const files = listFiles(folderPath)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const result = parseProjectPath(file)
      expect(result.ok, `invalid project path: ${file}`).toBe(true)
    }
  })

  test("expected diagnostics point to existing project paths with 1-based lines", () => {
    expect(Array.isArray(sample.diagnostics)).toBe(true)
    for (const diag of sample.diagnostics) {
      expect(["error", "warning", "info"]).toContain(diag.severity)
      const parsedPath = parseProjectPath(diag.path)
      expect(parsedPath.ok, `invalid diagnostic path: ${diag.path}`).toBe(true)
      expect(existsSync(join(folderPath, diag.path))).toBe(true)
      expect(Number.isInteger(diag.line)).toBe(true)
      expect(diag.line).toBeGreaterThanOrEqual(1)
      expect(diag.message.length).toBeGreaterThan(0)
    }
  })
})
