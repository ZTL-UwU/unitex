// Sessions for the unit tests, each compared with clean runs of the same files.
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, expect } from "vitest"

import { formatHash, texliveVersion } from "../src/pinned.ts"
import { differences } from "./driver-oracle.ts"
import { Bench, loadTools, type Content, type Tools } from "./node-session.ts"

export const article = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`

// The engine fixes the time of the whole thread.
const { now } = Date
let tools: Tools
beforeAll(() => {
  const folder = join(import.meta.dirname, "texlive")
  tools = loadTools(folder, texliveVersion, join(folder, formatHash))
})
const benches: Bench[] = []
afterEach(() => {
  for (const bench of benches.splice(0)) bench.close()
})
afterAll(() => {
  Date.now = now
})

export function open(
  files: Record<string, Content>,
  main = "main.tex",
  space: { isSlow?: boolean } = {}
) {
  const bench = new Bench(tools, new Map(Object.entries(files)), main, space)
  benches.push(bench)
  return bench
}

/** Changes files, compiles, and expects what a clean run gives. */
export async function follow(
  bench: Bench,
  files: Record<string, Content | null> = {}
) {
  bench.change(files)
  await bench.compile()
  expect(bench.viewer.end).toBe("done")
  expect(bench.viewer.isIncomplete).toBe(false)
  const clean = await bench.clean()
  expect(differences(bench.viewer, clean)).toEqual([])
  return clean
}
