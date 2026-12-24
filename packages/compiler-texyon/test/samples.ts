import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"

import type { Files } from "./setup.ts"

const root = join(import.meta.dirname, "../../../samples")

export interface Sample {
  id: string
  folder: string
  requirement: { language: string; engine: string; main: string }
  expect: "ok" | "error"
  pages?: number
  diagnostics: {
    severity: string
    path: string
    line: number
    message: string
  }[]
}

export const samples = (
  JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as {
    samples: Sample[]
  }
).samples.filter(({ requirement }) => requirement.language === "latex")

export function sampleFiles(folder: string): Files {
  const base = join(root, folder)
  return Object.fromEntries(
    readdirSync(base, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        const name = relative(base, path).split(sep).join("/")
        const isBinary = /\.(?:png|pdf|jpg|otf|ttf|tfm|vf)$/.test(name)
        const data = readFileSync(path)
        return [name, isBinary ? new Uint8Array(data) : data.toString()]
      })
  )
}
